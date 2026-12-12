import type {
  ChatMessageRole,
  ChatMessageFeature,
  ChatMessageRecord,
} from "../shared/types";

// minimal message record returned by an adapter's api loader. order is the
// position in the linear conversation thread, 1-indexed.
export interface ApiMessage {
  id: string;                // the site's own message id
  role: ChatMessageRole;
  text: string;
  features: ChatMessageFeature[];
  order: number;
  // ids of additional site messages collapsed into this record (e.g. a
  // preamble bubble + the real answer). used by dedup to map both dom turns
  // to the same marker.
  absorbedMsgIds?: string[];
}

// how the rail addresses one rendered message element.
export interface MessageIds {
  // the site's own message id — the canonical key, matched against api records
  msgId?: string;
  // a dom attribute value that finds the element again after a re-render
  anchor?: string;
  // sort position when no api order is known
  order?: number;
}

// sites that virtualize long threads: the seek steers toward a target by
// comparing it with whichever anchors are rendered right now.
export interface SeekSupport {
  // rendered anchors inside the scroll container, in dom order
  anchors(container: HTMLElement): { id: string; el: HTMLElement }[];
  // the anchor id each message lives under (same length as `messages`)
  anchorIds(messages: ChatMessageRecord[]): (string | null)[];
}

// the site's per-message action row, where the inline bookmark star goes.
export interface ActionRowSupport {
  selector: string;
  // which message a row belongs to
  messageFor(row: HTMLElement): Pick<MessageIds, "msgId" | "anchor"> | null;
  // class list for the star; defaults to copying a native button in the row
  buttonClass?: string;
}

export interface ChatSiteAdapter {
  id: string;
  // the assistant's name as the site shows it ("ChatGPT", "Claude", ...)
  displayName: string;
  matchesLocation(location: Location): boolean;
  getConversationRoot(): HTMLElement | null;
  getScrollContainer(): HTMLElement | null;
  getMessageElements(root: HTMLElement): HTMLElement[];
  getMessageRole(element: HTMLElement): ChatMessageRole;
  getMessageText(element: HTMLElement): string;
  getMessageFeatures(element: HTMLElement, text: string): ChatMessageFeature[];
  getMessageIds(element: HTMLElement): MessageIds;
  // the live element for a record, or null while it isn't rendered
  findMessageElement(msg: ChatMessageRecord): HTMLElement | null;
  // the part of a message to outline after a jump; defaults to the element
  highlightTarget?(element: HTMLElement): HTMLElement;
  seek?: SeekSupport;
  actionRows?: ActionRowSupport;
  // only chatgpt has the dom-walk scan for chats the api can't load
  offersScan?: boolean;
  // optional: fetch the full conversation from the site's own backend so
  // the rail can populate without scrolling. throws on auth/network failure.
  loadConversation?(convId: string): Promise<ApiMessage[]>;
}
