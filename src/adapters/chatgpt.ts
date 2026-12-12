import type { ChatSiteAdapter, ApiMessage, MessageIds } from "./types";
import type { ChatMessageRole, ChatMessageRecord } from "../shared/types";
import { safeTextContent } from "../shared/utils";
import { findBubble, isScrollable, cssEscape } from "../shared/dom";
import { activeThread } from "./chatgptThread";
import { SITES } from "../shared/sites";
import { detectFeaturesFromText, detectFeaturesFromElement } from "./common";

// fetch the conversation tree from chatgpt's own backend. uses the page's
// existing auth session (cookie + bearer token from /api/auth/session) —
// no user setup required. returns messages in linear order following the
// current_node parent chain, which matches what chatgpt displays after
// edits/regenerations.
async function loadConversationFromApi(convId: string): Promise<ApiMessage[]> {
  const sessionRes = await fetch("/api/auth/session", { credentials: "same-origin" });
  if (!sessionRes.ok) throw new Error(`session ${sessionRes.status}`);
  const session = await sessionRes.json();
  const token = session?.accessToken;
  if (!token) throw new Error("no access token");

  const convRes = await fetch(`/backend-api/conversation/${convId}`, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: "same-origin",
  });
  if (!convRes.ok) throw new Error(`conversation ${convRes.status}`);
  const data = await convRes.json();

  const mapping = data?.mapping;
  if (!mapping || typeof mapping !== "object") {
    throw new Error("conversation missing mapping");
  }

  // walk current_node back to root via parent pointers so we get the active
  // branch of the tree (chatgpt stores edits as siblings). then reverse for
  // chronological order.
  const chain: string[] = [];
  let cursor: string | null | undefined = data.current_node;
  const seen = new Set<string>();
  while (cursor && mapping[cursor] && !seen.has(cursor)) {
    seen.add(cursor);
    chain.push(cursor);
    cursor = mapping[cursor].parent ?? null;
  }
  chain.reverse();

  const messages: ApiMessage[] = [];
  let order = 1;
  for (const nodeId of chain) {
    const node = mapping[nodeId];
    const msg = node?.message;
    if (!msg) continue;
    const role = msg.author?.role;
    if (role !== "user" && role !== "assistant") continue;

    // skip internal-only assistant payloads (thoughts, reasoning_recap,
    // model_editable_context, code, etc.) — these are part of the chain but
    // never rendered as visible turns. only `text` and `multimodal_text`
    // produce dom turns the user sees.
    const contentType = msg.content?.content_type;
    if (contentType !== "text" && contentType !== "multimodal_text") continue;

    const parts: unknown[] = msg.content?.parts ?? [];
    const stringText = parts
      .filter((p): p is string => typeof p === "string")
      .join("\n")
      .trim();
    const hasImage = parts.some(
      (p) =>
        p && typeof p === "object" && (p as { content_type?: string }).content_type === "image_asset_pointer"
    );

    let text = stringText;
    if (text.length === 0) {
      // image-only user uploads (no caption) and similar attachment-only
      // messages still render as visible turns. give them a placeholder so
      // they aren't dropped — without this the live dom walk treats them as
      // orphan messages and assigns generated ids that diverge from the api
      // order, shifting subsequent markers.
      if (hasImage) text = "[image]";
      else if (parts.length > 0) text = "[attachment]";
      else continue;
    }

    const features = detectFeaturesFromText(text);
    if (hasImage && !features.includes("image")) features.push("image");

    messages.push({
      id: nodeId,
      role,
      text,
      features,
      order: order++,
    });
  }

  // collapse consecutive same-role assistant messages into one logical reply.
  // chatgpt's "search" / "research" flows produce a brief preamble bubble,
  // then tool nodes, then the real answer — each visible bubble is its own
  // mapping node with content_type='text', so without merging the rail
  // shows two markers for one perceptual response. tool / reasoning nodes
  // between them are already filtered out by the content_type check above,
  // so any same-role pair we see here is a candidate. user-side same-role
  // pairs are not merged (each user message is its own intent).
  const merged: ApiMessage[] = [];
  for (const m of messages) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === "assistant" && m.role === "assistant") {
      prev.text = `${prev.text}\n\n${m.text}`;
      const absorbed = prev.absorbedMsgIds ?? [];
      absorbed.push(m.id);
      prev.absorbedMsgIds = absorbed;
      for (const f of m.features) {
        if (!prev.features.includes(f)) prev.features.push(f);
      }
      continue;
    }
    merged.push(m);
  }

  // re-number order so it remains dense (1..N) after the collapse.
  merged.forEach((m, i) => {
    m.order = i + 1;
  });

  return merged;
}

// current chatgpt (post-2026 dom rewrite) stamps each visible turn with
// `data-chatgpt-search-unit-key="fallback-turn-{N}:{slot}:{role}"`, carries
// the message uuid(s) in `data-chatgpt-search-message-ids` on the same
// wrapper, and uses `data-user-message-bubble` / `data-dil-message-id` /
// `data-markdown-copy` for the message bodies. the legacy selectors
// (`conversation-turn-N`, `data-message-author-role`, `data-message-id`,
// `.markdown` / `prose`) are still queried as a fallback so a user on a
// pre-rollout client keeps a working rail.
const UNIT_KEY = "data-chatgpt-search-unit-key";
const USER_BUBBLE = "data-user-message-bubble";
const ASSISTANT_MSG_ID = "data-dil-message-id";
const ASSISTANT_CONTENT = "data-markdown-copy";

function roleFromUnitKey(key: string | null): ChatMessageRole | null {
  if (!key) return null;
  if (key.endsWith(":user")) return "user";
  if (key.endsWith(":assistant")) return "assistant";
  return null;
}

function isExcluded(el: HTMLElement): boolean {
  if (el.closest("nav")) return true;
  if (el.closest("[role='dialog'], [role='alertdialog']")) return true;
  if (el.closest("#prompt-textarea, [data-testid='composer-background']")) return true;
  return false;
}

// outermost wins — drop any el that is inside another el in the same list
function keepOutermost(els: HTMLElement[]): HTMLElement[] {
  return els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
}

// discovery counter for turns with no parseable number
let discoverySeq = 0;

// mirrors chatgpt's own small action-row buttons so the star inherits their
// hover state, focus ring and hit area. `shrink-0` matters on assistant rows:
// those use flex-wrap with a max width, and other extensions' buttons fill
// the row, so without it the star can collapse to 0 or wrap below.
const STAR_CLASS =
  "no-drag cursor-interaction items-center select-none shrink-0 " +
  "focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0 " +
  "whitespace-nowrap flex border gap-1 rounded-full electron:rounded-md " +
  "text-tertiary not-disabled:not-aria-disabled:hover:bg-primary-ghost-hover " +
  "border-transparent electron:p-1 flex items-center justify-center p-0.5";

function idsFromWrapper(wrapper: HTMLElement): Pick<MessageIds, "msgId" | "anchor"> {
  const first = wrapper
    .getAttribute("data-chatgpt-search-message-ids")
    ?.split(/\s+/)
    .find((s) => s.length > 0);
  const dil = wrapper
    .querySelector<HTMLElement>(`[${ASSISTANT_MSG_ID}]`)
    ?.getAttribute(ASSISTANT_MSG_ID);
  return {
    msgId: first ?? dil ?? undefined,
    anchor: wrapper.getAttribute(UNIT_KEY) ?? undefined,
  };
}

// which message an action row belongs to. user rows sit inside the unit
// wrapper; assistant rows are a sibling of the body inside a shared turn
// container, so walk back through prior siblings for the nearest wrapper.
function messageForActionRow(row: HTMLElement): Pick<MessageIds, "msgId" | "anchor"> | null {
  const direct = row.closest<HTMLElement>(`[${UNIT_KEY}]`);
  if (direct) return idsFromWrapper(direct);

  let node: Element | null = row;
  while (node && node.parentElement) {
    for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
      if (sib instanceof HTMLElement && sib.hasAttribute(UNIT_KEY)) return idsFromWrapper(sib);
      const nested = sib.querySelectorAll<HTMLElement>(`[${UNIT_KEY}]`);
      if (nested.length > 0) return idsFromWrapper(nested[nested.length - 1]);
    }
    node = node.parentElement;
  }

  const legacy = row.closest<HTMLElement>("[data-testid^='conversation-turn-']");
  if (legacy) {
    return {
      msgId:
        legacy.querySelector<HTMLElement>("[data-message-author-role]")?.getAttribute("data-message-id") ??
        undefined,
      anchor: legacy.getAttribute("data-testid") ?? undefined,
    };
  }
  return null;
}

const chatgptAdapter: ChatSiteAdapter = {
  id: "chatgpt",
  displayName: SITES.chatgpt.name,

  matchesLocation(location: Location): boolean {
    return (
      location.hostname === "chatgpt.com" ||
      location.hostname === "chat.openai.com"
    );
  },

  getScrollContainer(): HTMLElement | null {
    const thread = activeThread();
    if (thread && isScrollable(thread)) return thread;
    // pre-rewrite chatgpt dom
    const root = document.querySelector<HTMLElement>("[data-scroll-root]");
    if (root && isScrollable(root)) return root;
    // older: react-scroll-to-bottom's first scrolling child
    const rtb = document.querySelector<HTMLElement>("[class*='react-scroll-to-bottom']");
    for (const child of Array.from(rtb?.children ?? [])) {
      if (child instanceof HTMLElement && isScrollable(child)) return child;
    }
    return null;
  },

  getConversationRoot(): HTMLElement | null {
    return (
      activeThread() ??
      document.querySelector<HTMLElement>("main [class*='react-scroll-to-bottom']") ??
      document.querySelector<HTMLElement>("main") ??
      document.body
    );
  },

  getMessageElements(root: HTMLElement): HTMLElement[] {
    // primary (current dom): one wrapper per visible message, role baked
    // into the search-unit-key suffix. filter out any search-unit-key
    // values whose role is neither user nor assistant (shouldn't happen,
    // but guards against future variants like `:system`).
    const byUnit = Array.from(
      root.querySelectorAll<HTMLElement>(`[${UNIT_KEY}]`)
    )
      .filter((el) => !isExcluded(el))
      .filter((el) => roleFromUnitKey(el.getAttribute(UNIT_KEY)) !== null);

    if (byUnit.length > 0) return keepOutermost(byUnit);

    // legacy: pre-rewrite conversation-turn-N wrappers.
    const byTurn = Array.from(
      root.querySelectorAll<HTMLElement>("[data-testid^='conversation-turn-']")
    )
      .filter((el) => !isExcluded(el))
      .filter((el) =>
        el.querySelector(
          "[data-message-author-role='user'], [data-message-author-role='assistant'], .markdown, [class*='markdown'], [class*='prose']"
        )
      );

    if (byTurn.length > 0) return keepOutermost(byTurn);

    // fallback: data-message-author-role directly (older/alternate chatgpt builds)
    const byRole = Array.from(
      root.querySelectorAll<HTMLElement>("[data-message-author-role='user'], [data-message-author-role='assistant']")
    ).filter((el) => !isExcluded(el));

    return byRole.length > 0 ? keepOutermost(byRole) : [];
  },

  getMessageRole(element: HTMLElement): ChatMessageRole {
    // primary: role encoded in the search-unit-key suffix.
    const unit = roleFromUnitKey(element.getAttribute(UNIT_KEY));
    if (unit) return unit;

    // legacy direct attribute (when getMessageElements returned the
    // author-role node itself)
    const direct = element.getAttribute("data-message-author-role");
    if (direct === "user") return "user";
    if (direct === "assistant") return "assistant";

    // legacy: scan all descendants with the attribute and prefer 'assistant'.
    // some older chatgpt modes nested a user-role node inside the assistant
    // turn, and the previous first-match lookup mis-labeled the whole turn.
    const children = element.querySelectorAll<HTMLElement>("[data-message-author-role]");
    let hasUser = false;
    for (const c of children) {
      const r = c.getAttribute("data-message-author-role");
      if (r === "assistant") return "assistant";
      if (r === "user") hasUser = true;
    }

    // structural fallbacks for the new dom (used when a search-unit-key
    // wrapper is absent for some reason — e.g. a partial/streaming mount).
    if (element.querySelector(`[${USER_BUBBLE}]`)) return "user";
    if (element.querySelector(`[${ASSISTANT_MSG_ID}], [${ASSISTANT_CONTENT}="contents"]`)) {
      return "assistant";
    }

    // last-resort: prose/markdown body outside any user-role descendant.
    const prose = element.querySelector<HTMLElement>(
      ".markdown, [class*='markdown'], [class*='prose']"
    );
    if (prose) {
      const userBody = element.querySelector<HTMLElement>("[data-message-author-role='user']");
      if (!userBody || !userBody.contains(prose)) return "assistant";
    }

    if (hasUser) return "user";
    return "unknown";
  },

  getMessageText(element: HTMLElement): string {
    // new dom: user bubble body (no "You said:" prefix, no action buttons).
    const userBubble = element.querySelector<HTMLElement>(`[${USER_BUBBLE}]`);
    if (userBubble) return safeTextContent(userBubble);

    // new dom: assistant markdown wrapper or dil renderer root. prefer the
    // markdown-copy="contents" node because it mirrors what chatgpt's own
    // copy-button exports — stripped of role labels and action rows.
    const assistantContent = element.querySelector<HTMLElement>(
      `[${ASSISTANT_CONTENT}="contents"]`
    );
    if (assistantContent) return safeTextContent(assistantContent);
    const dilRoot = element.querySelector<HTMLElement>(`[${ASSISTANT_MSG_ID}]`);
    if (dilRoot) return safeTextContent(dilRoot);

    // legacy
    const prose = element.querySelector<HTMLElement>(
      "[class*='prose'], .markdown, [class*='markdown']"
    );
    if (prose) return safeTextContent(prose);

    const authored = element.querySelector<HTMLElement>(
      "[data-message-author-role='user'], [data-message-author-role='assistant']"
    );
    if (authored) return safeTextContent(authored);

    return safeTextContent(element);
  },

  getMessageFeatures: detectFeaturesFromElement,

  getMessageIds(el: HTMLElement): MessageIds {
    // sort key: turn number from the legacy unit key / conversation-turn-N
    // testid, else discovery order. stamped once so re-renders keep it.
    if (!el.dataset.chatmapOrder) {
      const unitN = el.getAttribute(UNIT_KEY)?.match(/-turn-(\d+)/);
      const testN = el.getAttribute("data-testid")?.match(/(\d+)$/);
      el.dataset.chatmapOrder = unitN?.[1] ?? testN?.[1] ?? String(Date.now() + discoverySeq++);
    }
    // message uuid: space-separated list on the wrapper (several when a reply
    // was collapsed internally), the assistant body's dil id, or legacy
    const legacyId = el
      .querySelector<HTMLElement>("[data-message-author-role]")
      ?.getAttribute("data-message-id");
    const { msgId, anchor } = idsFromWrapper(el);
    return {
      msgId: msgId ?? legacyId ?? undefined,
      anchor: anchor ?? el.getAttribute("data-testid") ?? undefined,
      order: parseInt(el.dataset.chatmapOrder),
    };
  },

  findMessageElement(msg: ChatMessageRecord): HTMLElement | null {
    if (msg.chatgptMsgId) {
      const id = cssEscape(msg.chatgptMsgId);
      // wrapper carries a space-separated id list; `~=` matches one token
      const byUnit = document.querySelector<HTMLElement>(`[data-chatgpt-search-message-ids~="${id}"]`);
      if (byUnit) return byUnit;
      // assistant body: climb to the wrapper so the scroll offset covers the
      // whole message block
      const byDil = document.querySelector<HTMLElement>(`[${ASSISTANT_MSG_ID}="${id}"]`);
      if (byDil) return byDil.closest<HTMLElement>(`[${UNIT_KEY}]`) ?? byDil;
      const legacy = document.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
      if (legacy) return legacy.closest<HTMLElement>("[data-testid^='conversation-turn-']") ?? legacy;
    }
    if (msg.domAnchor) {
      const a = cssEscape(msg.domAnchor);
      return (
        document.querySelector<HTMLElement>(`[${UNIT_KEY}="${a}"]`) ??
        document.querySelector<HTMLElement>(`[data-testid="${a}"]`)
      );
    }
    return null;
  },

  highlightTarget(turn: HTMLElement): HTMLElement {
    const body =
      turn.querySelector<HTMLElement>(
        `[${USER_BUBBLE}], [${ASSISTANT_CONTENT}='contents'], [${ASSISTANT_MSG_ID}], [data-message-author-role]`
      ) ?? turn;
    // the current user bubble is already the visual bubble; descending further
    // only insets the outline by its padding. the legacy role wrapper spans
    // the full column with the bubble nested inside.
    return body.hasAttribute(USER_BUBBLE) ? body : findBubble(body);
  },

  // each rendered turn is a [data-turn-key] holding a user message and its
  // reply; the key is the opening user message's uuid
  seek: {
    anchors: (container) =>
      Array.from(container.querySelectorAll<HTMLElement>("[data-turn-key]")).map((el) => ({
        id: el.getAttribute("data-turn-key") ?? "",
        el,
      })),
    anchorIds(messages) {
      let turn: string | null = null;
      return messages.map((m) => {
        if (m.role === "user" && m.chatgptMsgId) turn = m.chatgptMsgId;
        return turn;
      });
    },
  },

  actionRows: {
    selector: ".turn-action-controls",
    messageFor: messageForActionRow,
    buttonClass: STAR_CLASS,
  },

  offersScan: true,

  loadConversation: loadConversationFromApi,
};

export default chatgptAdapter;
