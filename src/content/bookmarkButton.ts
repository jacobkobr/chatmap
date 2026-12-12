import type { BookmarkMap, ChatMapSettings } from "../shared/types";
import type { ChatSiteAdapter, ActionRowSupport } from "../adapters/types";
import { safeColor } from "../shared/utils";
import {
  bookmarkKey,
  legacyBookmarkKey,
  getConversationId,
  setBookmark,
  deleteBookmark,
  loadBookmarks,
  onBookmarksChanged,
} from "../storage/bookmarks";

// each site renders a per-message action row (copy / like / share / ...).
// we tag along at the end of it with a bookmark star so the user can mark a
// message in place, without rolling the cursor over to the minimap rail.

const BTN_FLAG = "data-chatmap-bookmark-btn";
const BTN_ATTR_SELECTOR = `[${BTN_FLAG}]`;

// lucide `star` (MIT). inlined because the content script runs inside the
// site's own dom — pulling react or an icon lib for one glyph is overkill.
function starSvg(filled: boolean, rawColor: string, size: number): string {
  const color = safeColor(rawColor, "#ec4899");
  const fill = filled ? color : "none";
  const stroke = filled ? color : "currentColor";
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" ` +
    `stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ` +
    `aria-hidden="true" focusable="false">` +
    `<polygon points="12 2 15.09 8.26 22 9.27 16.18 14.14 17.82 21.02 12 17.77 6.18 21.02 7.82 14.14 2 9.27 8.91 8.26 12 2"/>` +
    `</svg>`
  );
}

interface Anchors {
  chatgptMsgId?: string;
  domAnchor?: string;
}

// native buttons actually drawn in the row — screen-reader-only ones are
// 1px wide, and hidden rows report 0
function visibleButtons(row: HTMLElement): HTMLElement[] {
  return Array.from(
    row.querySelectorAll<HTMLElement>(`button:not(${BTN_ATTR_SELECTOR})`)
  ).filter((b) => b.offsetWidth > 4);
}

// match the row's native buttons: their class list (so hover and focus
// styles apply) and their icon size. null when there's nothing to match
// yet — the row is re-checked on the next dom change.
function nativeLook(row: HTMLElement, rows: ActionRowSupport): { cls: string; size: number } | null {
  const native = visibleButtons(row)[0];
  if (!native && !rows.buttonClass) return null;
  const icon = native?.querySelector("svg")?.getBoundingClientRect().width;
  return {
    cls: rows.buttonClass ?? native.className,
    size: icon && icon >= 12 && icon <= 24 ? Math.round(icon) : 18,
  };
}

export interface BookmarkButtonsHandle {
  stop: () => void;
  updateSettings: (s: ChatMapSettings) => void;
}

export function startBookmarkButtons(
  adapter: ChatSiteAdapter,
  initial: ChatMapSettings
): BookmarkButtonsHandle {
  const rows = adapter.actionRows;
  if (!rows) return { stop: () => {}, updateSettings: () => {} };
  let settings = initial;
  let bookmarks: BookmarkMap = {};

  const lookup = (
    anchors: Anchors
  ): { marked: boolean; color: string } => {
    const convId = getConversationId();
    const k = bookmarkKey(convId, anchors.domAnchor, anchors.chatgptMsgId);
    const legacy = legacyBookmarkKey(convId, anchors.domAnchor);
    const bm =
      (k && bookmarks[k]) || (legacy && bookmarks[legacy]) || undefined;
    if (bm) {
      return { marked: true, color: bm.color ?? settings.quickBookmarkColor };
    }
    return { marked: false, color: settings.quickBookmarkColor };
  };

  const renderButton = (btn: HTMLButtonElement) => {
    const raw = btn.dataset.chatmapAnchors;
    if (!raw) return;
    const anchors = JSON.parse(raw) as Anchors;
    const { marked, color } = lookup(anchors);
    btn.innerHTML = starSvg(marked, color, Number(btn.dataset.chatmapSize) || 18);
    btn.setAttribute("aria-pressed", marked ? "true" : "false");
    btn.title = marked
      ? "Remove bookmark (chatmap)"
      : "Bookmark message (chatmap)";
  };

  const refreshAll = () => {
    document
      .querySelectorAll<HTMLButtonElement>(BTN_ATTR_SELECTOR)
      .forEach(renderButton);
  };

  const onToggle = async (btn: HTMLButtonElement) => {
    const raw = btn.dataset.chatmapAnchors;
    if (!raw) return;
    const anchors = JSON.parse(raw) as Anchors;
    const convId = getConversationId();
    const k = bookmarkKey(convId, anchors.domAnchor, anchors.chatgptMsgId);
    const legacy = legacyBookmarkKey(convId, anchors.domAnchor);
    if (!k) return;
    const existing =
      bookmarks[k] ?? (legacy ? bookmarks[legacy] : undefined);
    try {
      if (existing) {
        await deleteBookmark(k);
        if (legacy && legacy !== k) await deleteBookmark(legacy);
      } else {
        await setBookmark(k, {
          color: settings.quickBookmarkColor,
          createdAt: Date.now(),
        });
      }
    } catch (_) {
      // extension context invalidated — the rail polls the same signal and
      // surfaces the reload notice, so no need to double-warn here.
    }
  };

  const makeButton = (row: HTMLElement): HTMLButtonElement | null => {
    const ids = rows.messageFor(row);
    if (!ids || (!ids.msgId && !ids.anchor)) return null;
    const anchors: Anchors = { chatgptMsgId: ids.msgId, domAnchor: ids.anchor };
    const look = nativeLook(row, rows);
    if (!look) return null;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = look.cls;
    btn.dataset.chatmapSize = String(look.size);
    btn.setAttribute(BTN_FLAG, "true");
    btn.setAttribute("aria-label", "Bookmark message");
    btn.dataset.chatmapAnchors = JSON.stringify(anchors);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void onToggle(btn);
    });
    renderButton(btn);
    return btn;
  };

  const inject = () => {
    document.querySelectorAll<HTMLElement>(rows.selector).forEach((row) => {
      if (row.querySelector(BTN_ATTR_SELECTOR)) return;
      const btn = makeButton(row);
      if (!btn) return;
      // right after the last native button: some rows end in a spacer that
      // would push an appended star to the far edge
      const buttons = visibleButtons(row);
      let after: Element | null = buttons[buttons.length - 1] ?? null;
      while (after && after.parentElement !== row) after = after.parentElement;
      row.insertBefore(btn, after ? after.nextSibling : null);
    });
  };

  // chatgpt's streaming + virtualization fires a lot of mutations per
  // second; coalesce into one inject pass per frame so we never ship a
  // visible flicker and never queue dozens of selector walks.
  let rafPending = false;
  const schedule = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      inject();
    });
  };
  const mo = new MutationObserver(schedule);
  mo.observe(document.body, { childList: true, subtree: true });

  const unsubBookmarks = onBookmarksChanged((map) => {
    bookmarks = map;
    refreshAll();
  });

  loadBookmarks().then((map) => {
    bookmarks = map;
    inject();
    refreshAll();
  });

  inject();

  return {
    stop: () => {
      mo.disconnect();
      try {
        unsubBookmarks();
      } catch (_) {
        /* storage listener was already torn down */
      }
      document
        .querySelectorAll(BTN_ATTR_SELECTOR)
        .forEach((el) => el.remove());
    },
    updateSettings: (s) => {
      settings = s;
      refreshAll();
    },
  };
}
