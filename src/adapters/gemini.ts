import type { ChatSiteAdapter, MessageIds } from "./types";
import type { ChatMessageRole, ChatMessageRecord } from "../shared/types";
import { safeTextContent } from "../shared/utils";
import { findBubble } from "../shared/dom";
import { detectFeaturesFromElement } from "./common";
import { SITES } from "../shared/sites";

// gemini renders each turn as a .conversation-container whose id is the
// turn's own id, holding a <user-query> and a <model-response>. it pages
// older turns in from the top but never unmounts any, so the page itself is
// the source of truth — there's no public conversation api to lean on.
const TURN = ".conversation-container";
const MESSAGE = "user-query, model-response";
const HIDDEN = ".cdk-visually-hidden, .sr-only, button";

function turnOf(el: Element): HTMLElement | null {
  return el.closest<HTMLElement>(TURN);
}

function isUser(el: Element): boolean {
  return el.tagName.toLowerCase() === "user-query";
}

// strip screen-reader labels ("You said", "Gemini said") and button text
function visibleText(el: HTMLElement | null): string {
  if (!el) return "";
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(HIDDEN).forEach((n) => n.remove());
  return safeTextContent(copy);
}

const geminiAdapter: ChatSiteAdapter = {
  id: "gemini",
  displayName: SITES.gemini.name,

  matchesLocation: (location) => location.hostname === "gemini.google.com",

  getConversationRoot: () =>
    document.querySelector<HTMLElement>("infinite-scroller.chat-history"),

  getScrollContainer: () => geminiAdapter.getConversationRoot(),

  getMessageElements: (root) =>
    Array.from(root.querySelectorAll<HTMLElement>(MESSAGE)).filter((el) => turnOf(el)),

  getMessageRole: (el): ChatMessageRole => (isUser(el) ? "user" : "assistant"),

  getMessageText: (el) =>
    isUser(el)
      ? visibleText(el.querySelector<HTMLElement>(".query-text") ?? el)
      : visibleText(el.querySelector<HTMLElement>("message-content") ?? el),

  getMessageFeatures: detectFeaturesFromElement,

  getMessageIds(el): MessageIds {
    const turn = turnOf(el);
    if (!turn?.id) return {};
    const id = `${turn.id}:${isUser(el) ? "u" : "m"}`;
    // no api order, so count back from the newest turn: gemini loads the
    // latest turns first and only ever prepends older ones, so this stays
    // put while history pages in and across reloads
    const turns = Array.from(turn.parentElement?.querySelectorAll(TURN) ?? []);
    const fromEnd = turns.indexOf(turn) - turns.length;
    return { msgId: id, anchor: id, order: fromEnd * 2 + (isUser(el) ? 0 : 1) };
  },

  findMessageElement(msg: ChatMessageRecord) {
    const id = msg.chatgptMsgId ?? msg.domAnchor;
    if (!id) return null;
    const [turnId, part] = id.split(":");
    return (
      document.getElementById(turnId)?.querySelector<HTMLElement>(
        part === "u" ? "user-query" : "model-response"
      ) ?? null
    );
  },

  highlightTarget(el) {
    if (isUser(el)) {
      // the visible bubble is the first ancestor of the text with a background
      const text = el.querySelector<HTMLElement>(".query-text");
      for (let n: HTMLElement | null = text; n && n !== el; n = n.parentElement) {
        if (getComputedStyle(n).backgroundColor !== "rgba(0, 0, 0, 0)") return n;
      }
      return text ?? el;
    }
    return findBubble(el.querySelector<HTMLElement>("message-content") ?? el);
  },

  seek: {
    anchors: (container) =>
      Array.from(container.querySelectorAll<HTMLElement>(TURN)).map((el) => ({ id: el.id, el })),
    anchorIds: (messages) =>
      messages.map((m) => (m.chatgptMsgId ?? m.domAnchor)?.split(":")[0] ?? null),
  },

  // replies only: the buttons live in an inner flex row. the prompt's actions
  // fade in on hover by their wrappers, which a star dropped in can't share
  actionRows: {
    selector: "model-response message-actions .buttons-container-v2",
    messageFor(row) {
      const turn = turnOf(row);
      return turn?.id ? { msgId: `${turn.id}:m`, anchor: `${turn.id}:m` } : null;
    },
  },
};

export default geminiAdapter;
