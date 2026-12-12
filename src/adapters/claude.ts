import type { ChatSiteAdapter, ApiMessage, MessageIds } from "./types";
import type { ChatMessageRole, ChatMessageRecord } from "../shared/types";
import { safeTextContent } from "../shared/utils";
import { scrollableAncestor, cssEscape, findBubble } from "../shared/dom";
import { detectFeaturesFromText, detectFeaturesFromElement } from "./common";
import { SITES } from "../shared/sites";

// claude.ai renders each message as an <article data-transcript-row> that
// carries its role (data-perf-row), uuid (data-of) and position. long chats
// are virtualized: older history pages in 32 at a time from the top, and
// only messages near the viewport (plus the last few) stay mounted.
const ROW = "[data-transcript-row]";

interface ClaudeBlock {
  type: string;
  text?: string;
  // tool_use: short status line ("Searching the web")
  message?: string;
  // tool_result: what the tool returned
  content?: { type: string; text?: string }[];
}

interface ClaudeMessage {
  uuid: string;
  sender: string;
  text?: string;
  content?: ClaudeBlock[];
  files?: unknown[];
  attachments?: unknown[];
  parent_message_uuid?: string;
}

// the org id goes into an authenticated api path, so only a plain id passes
const ORG_ID = /^[A-Za-z0-9-]+$/;

async function orgId(): Promise<string> {
  const raw = document.cookie.match(/(?:^|; )lastActiveOrg=([^;]+)/)?.[1];
  const fromCookie = raw ? decodeURIComponent(raw) : "";
  if (ORG_ID.test(fromCookie)) return fromCookie;
  const res = await fetch("/api/organizations", { credentials: "include" });
  if (!res.ok) throw new Error(`organizations ${res.status}`);
  const orgs: { uuid: string; capabilities?: string[] }[] = await res.json();
  const chat = orgs.find((o) => o.capabilities?.includes("chat")) ?? orgs[0];
  if (!chat || !ORG_ID.test(chat.uuid)) throw new Error("no organization");
  return chat.uuid;
}

export interface ClaudeConversation {
  chat_messages?: ClaudeMessage[];
  current_leaf_message_uuid?: string;
}

// fetch the conversation from claude's own backend with the page's session
// cookie
async function loadConversationFromApi(convId: string): Promise<ApiMessage[]> {
  const org = await orgId();
  const res = await fetch(
    `/api/organizations/${org}/chat_conversations/${convId}?tree=True&rendering_mode=messages&render_all_tools=true`,
    { credentials: "include" }
  );
  if (!res.ok) throw new Error(`conversation ${res.status}`);
  return parseConversation(await res.json());
}

// walk the active branch back from the current leaf — the tree holds every
// edit and retry, the page only shows one path — and keep each message the
// page renders
export function parseConversation(data: ClaudeConversation): ApiMessage[] {
  const all = data.chat_messages ?? [];
  const byId = new Map(all.map((m) => [m.uuid, m]));

  const chain: ClaudeMessage[] = [];
  const seen = new Set<string>();
  let cursor = data.current_leaf_message_uuid;
  while (cursor && byId.has(cursor) && !seen.has(cursor)) {
    seen.add(cursor);
    const m = byId.get(cursor)!;
    chain.push(m);
    cursor = m.parent_message_uuid;
  }
  const ordered = chain.length ? chain.reverse() : all;

  return ordered.flatMap((m, i): ApiMessage[] => {
    const role: ChatMessageRole = m.sender === "human" ? "user" : "assistant";
    // only visible text blocks — thinking and tool calls aren't the reply
    const blocks = m.content?.filter((c) => c.type === "text" && c.text) ?? [];
    const hasImage =
      (m.files?.length ?? 0) > 0 || m.content?.some((c) => c.type === "image");
    let text = (blocks.length ? blocks.map((c) => c.text).join("\n\n") : m.text ?? "").trim();
    if (!text) {
      // a reply made only of tool calls still renders their output, so it
      // needs a marker; preview it with what the tools returned
      const results = (m.content ?? []).flatMap((c) =>
        c.type === "tool_result" ? (c.content ?? []).map((x) => x.text ?? "") : []
      );
      text =
        results.join("\n\n").trim() ||
        m.content?.find((c) => c.type === "tool_use")?.message ||
        (m.content?.some((c) => c.type === "tool_use") ? "[tool use]" : "");
    }
    if (!text) {
      if (hasImage) text = "[image]";
      else if (m.attachments?.length) text = "[attachment]";
      else return [];
    }
    const features = detectFeaturesFromText(text);
    if (hasImage) features.push("image");
    return [{ id: m.uuid, role, text, features, order: i + 1 }];
  });
}

const claudeAdapter: ChatSiteAdapter = {
  id: "claude",
  displayName: SITES.claude.name,

  matchesLocation: (location) => location.hostname === "claude.ai",

  getConversationRoot: () =>
    document.querySelector<HTMLElement>("[data-testid='transcript-list']"),

  getScrollContainer() {
    return scrollableAncestor(claudeAdapter.getConversationRoot());
  },

  getMessageElements: (root) => Array.from(root.querySelectorAll<HTMLElement>(ROW)),

  getMessageRole(el): ChatMessageRole {
    const r = el.dataset.perfRow;
    if (r === "human") return "user";
    if (r === "assistant") return "assistant";
    return "unknown";
  },

  getMessageText(el) {
    const body = el.querySelector<HTMLElement>(
      "[data-testid='user-message'], [data-testid='assistant-message']"
    );
    if (!body) return "";
    // drop what claude itself leaves out of the message: screen-reader
    // copies ("Claude responded: …") and the thinking summary line, both
    // flagged data-find-omitted
    const copy = body.cloneNode(true) as HTMLElement;
    copy
      .querySelectorAll("[data-find-omitted], [data-testid='TurnStatus'], .sr-only, button")
      .forEach((n) => n.remove());
    return safeTextContent(copy);
  },

  getMessageFeatures: detectFeaturesFromElement,

  getMessageIds(el): MessageIds {
    const id = el.dataset.of;
    // positions renumber as older history pages in, but the distance from
    // the newest loaded message stays put
    const pos = Number(el.dataset.messagePosition);
    const count = Number(el.dataset.messageCount);
    return {
      msgId: id,
      anchor: id,
      order: Number.isFinite(pos) && Number.isFinite(count) ? pos - count : undefined,
    };
  },

  findMessageElement(msg: ChatMessageRecord) {
    const id = msg.chatgptMsgId ?? msg.domAnchor;
    return id ? document.querySelector<HTMLElement>(`${ROW}[data-of="${cssEscape(id)}"]`) : null;
  },

  highlightTarget(el) {
    const user = el.querySelector<HTMLElement>("[data-testid='user-message']");
    if (user) {
      // the visible bubble is the first ancestor with a background
      for (let n: HTMLElement | null = user; n && n !== el; n = n.parentElement) {
        if (getComputedStyle(n).backgroundColor !== "rgba(0, 0, 0, 0)") return n;
      }
      return user;
    }
    const reply = el.querySelector<HTMLElement>("[data-testid='assistant-message']");
    return reply ? findBubble(reply) : el;
  },

  seek: {
    anchors: (container) =>
      Array.from(container.querySelectorAll<HTMLElement>(`${ROW}[data-of]`)).map((el) => ({
        id: el.dataset.of ?? "",
        el,
      })),
    anchorIds: (messages) => messages.map((m) => m.chatgptMsgId ?? null),
  },

  actionRows: {
    selector: "[data-testid='message-actions'], [data-testid='user-message-actions']",
    messageFor(row) {
      const id = row.closest<HTMLElement>(ROW)?.dataset.of;
      return id ? { msgId: id, anchor: id } : null;
    },
  },

  loadConversation: loadConversationFromApi,
};

export default claudeAdapter;
