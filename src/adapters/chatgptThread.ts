import { getConversationId } from "../storage/bookmarks";

// chatgpt keeps previously opened conversations mounted (laid out at 0x0)
// after in-app navigation, so the first .thread-scroll-container in the
// document is often a stale thread from another chat. pick the one for the
// conversation in the url, else whichever one is actually laid out.
export function activeThread(): HTMLElement | null {
  const all = Array.from(
    document.querySelectorAll<HTMLElement>(".thread-scroll-container")
  );
  if (all.length <= 1) return all[0] ?? null;
  const convId = getConversationId();
  if (convId) {
    const mine = all.find((c) =>
      c.querySelector(
        `[data-chatgpt-conversation-selection-target="${convId.replace(/"/g, '\\"')}"]`
      )
    );
    if (mine) return mine;
  }
  return all.find((c) => c.clientHeight > 0) ?? all[all.length - 1];
}

// scope for turn lookups: the active thread when there is one, otherwise
// the whole document (legacy dom has no thread container).
export function threadScope(): ParentNode {
  return activeThread() ?? document;
}

// the <main> holding the open chat. stale chats each keep a 0x0 <main> of
// their own ahead of it in the document.
export function activeMain(): HTMLElement | null {
  const fromThread = activeThread()?.closest<HTMLElement>("main");
  if (fromThread) return fromThread;
  const all = Array.from(document.querySelectorAll<HTMLElement>("main"));
  return all.find((m) => m.getBoundingClientRect().width > 0) ?? all[0] ?? null;
}
