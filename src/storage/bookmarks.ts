import type { BookmarkMap, MessageBookmark } from "../shared/types";
import { BOOKMARKS_STORAGE_KEY } from "../shared/constants";
import { isExtensionAlive } from "../shared/extensionContext";

// conversation id from the current url. used as part of the bookmark key
// so two different chats can have bookmarks on the same turn without
// colliding. null on a fresh chat that hasn't been assigned an id yet.
//
// the id ends up in storage keys and in an authenticated api path, so only
// a plain id charset is accepted. the conv id alone is the key because it's
// globally unique — bookmarks survive a chat moving into or out of a
// chatgpt project.
const CONVERSATION_PATHS = [
  // chatgpt, plus chats nested under a project or custom gpt
  /^(?:\/g\/[^/]+)?\/c\/([A-Za-z0-9-]+)(?:[/?#]|$)/,
  // claude
  /^\/chat\/([A-Za-z0-9-]+)(?:[/?#]|$)/,
  // gemini, optionally under a second signed-in account
  /^(?:\/u\/\d+)?\/app\/([A-Za-z0-9]+)(?:[/?#]|$)/,
];

export function getConversationId(): string | null {
  for (const re of CONVERSATION_PATHS) {
    const m = location.pathname.match(re);
    if (m) return m[1];
  }
  return null;
}

// stable address for a bookmark. prefers the chatgpt msg uuid (canonical,
// returned by the api and survives any turn renumbering); falls back to
// the dom anchor (conversation-turn-N) when the msg uuid isn't known.
// returns null when convId and both anchors are missing — that's a brand
// new chat with no addressable turn yet.
export function bookmarkKey(
  convId: string | null,
  domAnchor: string | undefined,
  chatgptMsgId?: string
): string | null {
  if (!convId) return null;
  const anchor = chatgptMsgId || domAnchor;
  if (!anchor) return null;
  return `${convId}|${anchor}`;
}

// legacy lookup key for bookmarks that were saved before the msg-uuid
// preference landed. checked as a fallback in the rail's bookmark lookup
// so older marks keyed by conversation-turn-N still resolve.
export function legacyBookmarkKey(
  convId: string | null,
  domAnchor: string | undefined
): string | null {
  if (!convId || !domAnchor) return null;
  return `${convId}|${domAnchor}`;
}

export async function loadBookmarks(): Promise<BookmarkMap> {
  // dead context can't read storage — return empty rather than throwing
  if (!isExtensionAlive()) return {};
  return new Promise((resolve) => {
    chrome.storage.local.get(BOOKMARKS_STORAGE_KEY, (result) => {
      resolve((result[BOOKMARKS_STORAGE_KEY] as BookmarkMap) ?? {});
    });
  });
}

export async function setBookmark(
  key: string,
  bookmark: MessageBookmark
): Promise<void> {
  // surface a dead context to the caller so the save can prompt a reload
  // instead of silently doing nothing.
  if (!isExtensionAlive()) throw new Error("extension context invalidated");
  const all = await loadBookmarks();
  all[key] = bookmark;
  await new Promise<void>((resolve) => {
    chrome.storage.local.set({ [BOOKMARKS_STORAGE_KEY]: all }, () => resolve());
  });
}

export async function deleteBookmark(key: string): Promise<void> {
  if (!isExtensionAlive()) throw new Error("extension context invalidated");
  const all = await loadBookmarks();
  if (!(key in all)) return;
  delete all[key];
  await new Promise<void>((resolve) => {
    chrome.storage.local.set({ [BOOKMARKS_STORAGE_KEY]: all }, () => resolve());
  });
}

// subscribe to bookmark changes from any source (popup, other tabs, etc).
// returns an unsubscribe function.
export function onBookmarksChanged(cb: (map: BookmarkMap) => void): () => void {
  const handler = (
    changes: { [key: string]: chrome.storage.StorageChange },
    area: string
  ) => {
    if (area !== "local") return;
    if (!(BOOKMARKS_STORAGE_KEY in changes)) return;
    cb((changes[BOOKMARKS_STORAGE_KEY].newValue as BookmarkMap) ?? {});
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}
