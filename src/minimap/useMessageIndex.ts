import { useState, useEffect, useCallback, useRef } from "react";
import type {
  ChatMessageRecord,
  ConvCache,
  ChatLoadMode,
} from "../shared/types";
import type { ChatSiteAdapter } from "../adapters/types";
import { debounce, generateId, cleanPreviewText } from "../shared/utils";
import { PREVIEW_CHAR_LIMIT, DEBOUNCE_MS } from "../shared/constants";
import { getConversationId } from "../storage/bookmarks";
import { loadCache, saveCache, projectMarkers } from "../storage/markerCache";
import { activeThread } from "../adapters/chatgptThread";

function buildRecords(
  adapter: ChatSiteAdapter,
  root: HTMLElement
): ChatMessageRecord[] {
  const elements = adapter.getMessageElements(root);
  if (elements.length === 0) return [];

  return elements.map((el, i) => {
    const text = adapter.getMessageText(el);

    // stable id per element — stamped once, survives re-renders
    let id = el.dataset.chatmapId;
    if (!id) {
      id = generateId(`msg-${i}`);
      el.dataset.chatmapId = id;
    }

    // sort key — turn number parsed from the current search-unit-key
    // (`fallback-turn-{N}:…`), or from the legacy conversation-turn-N
    // testid, or discovery order.
    if (!el.dataset.chatmapOrder) {
      const unitN = el.getAttribute("data-chatgpt-search-unit-key")?.match(/-turn-(\d+)/);
      if (unitN) {
        el.dataset.chatmapOrder = unitN[1];
      } else {
        const m = el.getAttribute("data-testid")?.match(/(\d+)$/);
        el.dataset.chatmapOrder = m ? m[1] : String(Date.now() + i);
      }
    }

    // canonical dom anchor — survives react re-renders that drop our
    // stamped dataset attributes. prefer the current search-unit-key
    // (stable across virtualization and rebuilds, encodes role); fall back
    // to the legacy conversation-turn-N testid.
    const domAnchor =
      el.getAttribute("data-chatgpt-search-unit-key") ??
      el.getAttribute("data-testid") ??
      undefined;

    // chatgpt's internal message uuid. new dom stamps it (space-separated
    // when a response was internally collapsed from several nodes) on the
    // wrapper's data-chatgpt-search-message-ids. assistant bodies also
    // carry data-dil-message-id. legacy dom nested data-message-id under
    // [data-message-author-role].
    const msgIdsAttr = el.getAttribute("data-chatgpt-search-message-ids");
    const firstMsgId = msgIdsAttr?.split(/\s+/).find((s) => s.length > 0);
    const innerDil = el.querySelector<HTMLElement>("[data-dil-message-id]");
    const innerLegacy = el.querySelector<HTMLElement>("[data-message-author-role]");
    const chatgptMsgId =
      firstMsgId ??
      innerDil?.getAttribute("data-dil-message-id") ??
      innerLegacy?.getAttribute("data-message-id") ??
      undefined;

    // use adapter.getMessageText (targets prose/markdown container) for the
    // preview so we skip the surrounding role labels and reasoning chips,
    // then run a regex pass for anything that still leaks through.
    const cleaned = cleanPreviewText(text);
    const preview = cleaned.slice(0, PREVIEW_CHAR_LIMIT);

    const rect = el.getBoundingClientRect();
    const orderStr = el.dataset.chatmapOrder;
    const order = orderStr ? parseInt(orderStr) : undefined;
    return {
      id,
      role: adapter.getMessageRole(el),
      element: el,
      textPreview: preview,
      fullTextLength: text.length,
      features: adapter.getMessageFeatures(el, text),
      top: rect.top + window.scrollY,
      height: rect.height,
      domAnchor,
      chatgptMsgId,
      order,
      searchText: cleaned.toLowerCase(),
    };
  });
}

function isStreamingNow(): boolean {
  return !!(
    document.querySelector('[data-testid="stop-button"]') ||
    document.querySelector('[class*="result-streaming"]') ||
    document.querySelector('button[aria-label*="Stop"]')
  );
}

function isNearBottom(): boolean {
  // current chatgpt uses `.thread-scroll-container`; legacy build nests the
  // scroll node under `main [class*='react-scroll-to-bottom']`.
  const container =
    activeThread() ??
    document.querySelector<HTMLElement>("main [class*='react-scroll-to-bottom'] > div > div");
  if (container) return container.scrollHeight - container.scrollTop - container.clientHeight < 300;
  return document.documentElement.scrollHeight - window.scrollY - window.innerHeight < 300;
}

export function useMessageIndex(
  adapter: ChatSiteAdapter | null,
  chatLoadMode: ChatLoadMode = "scan"
) {
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [scrollHeight, setScrollHeight] = useState(1);
  const [isStreaming, setIsStreaming] = useState(false);
  const [unreadIds, setUnreadIds] = useState<Set<string>>(new Set());
  const [cacheLoaded, setCacheLoaded] = useState(false);
  const [cacheState, setCacheState] = useState<ConvCache | null>(null);
  const suppressUntilRef = useRef(0);
  const messagesRef = useRef<ChatMessageRecord[]>([]);
  // convId captured at mount — minimap is remounted on navigation so this
  // is stable for the lifetime of the hook.
  const convIdRef = useRef<string | null>(null);

  // accumulated record map — messages are added as chatgpt lazy-loads earlier
  // history but never removed within the same conversation. seeded from
  // chrome.storage.local cache on mount so the rail shows full history
  // immediately on refresh / chat reopen.
  const accumulatedRef = useRef<Map<string, ChatMessageRecord>>(new Map());

  const suppressRefresh = useCallback((ms: number) => {
    suppressUntilRef.current = Date.now() + ms;
  }, []);

  const markRead = useCallback((id: string) => {
    setUnreadIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const refresh = useCallback(() => {
    if (!adapter) return;

    const root = adapter.getConversationRoot();
    if (!root) {
      setMessages([]);
      return;
    }

    // detect navigation to a new conversation via the url conv id. anchor
    // overlap is unreliable because chatgpt's `conversation-turn-N` collides
    // across chats (chat A's turn-3 has the same data-testid as chat B's
    // turn-3), so we need the canonical url-based signal.
    const currentConvId = getConversationId();
    if (currentConvId !== convIdRef.current) {
      convIdRef.current = currentConvId;
      accumulatedRef.current.clear();
      setUnreadIds(new Set());
      setCacheLoaded(false);
      setCacheState(null);
      messagesRef.current = [];
      setMessages([]);

      if (currentConvId) {
        const seedFromCache = (cache: ConvCache | null) => {
          if (convIdRef.current !== currentConvId) return;
          if (cache && cache.markers.length > 0) {
            // dedup by domAnchor / chatgptMsgId in case live or api records
            // already landed
            const existingAnchors = new Set<string>();
            const existingMsgIds = new Set<string>();
            for (const r of accumulatedRef.current.values()) {
              if (r.domAnchor) existingAnchors.add(r.domAnchor);
              if (r.chatgptMsgId) existingMsgIds.add(r.chatgptMsgId);
            }
            for (const cm of cache.markers) {
              if (existingAnchors.has(cm.domAnchor)) continue;
              if (cm.chatgptMsgId && existingMsgIds.has(cm.chatgptMsgId)) continue;
              if (accumulatedRef.current.has(cm.id)) continue;
              accumulatedRef.current.set(cm.id, {
                id: cm.id,
                role: cm.role,
                textPreview: cm.textPreview,
                fullTextLength: cm.fullTextLength,
                features: cm.features,
                top: 0,
                height: 0,
                domAnchor: cm.domAnchor,
                chatgptMsgId: cm.chatgptMsgId,
                order: cm.order,
                absorbedMsgIds: cm.absorbedMsgIds,
              });
            }
            const seeded = Array.from(accumulatedRef.current.values()).sort(
              (a, b) => (a.order ?? 999999) - (b.order ?? 999999)
            );
            messagesRef.current = seeded;
            setMessages(seeded);
          }
          setCacheState(cache);
          setCacheLoaded(true);
        };

        const seedFromApi = async () => {
          try {
            const msgs = await adapter.loadConversation!(currentConvId);
            if (convIdRef.current !== currentConvId) return;
            if (msgs.length === 0) {
              loadCache(currentConvId).then(seedFromCache);
              return;
            }

            // the api result is the canonical source of truth: it's the
            // exact thread chatgpt is rendering, in the exact order. while
            // we were waiting on the async fetch, the initial dom walk
            // (which runs synchronously every refresh) may have populated
            // accumulatedRef with live records keyed by generated ids
            // (msg-N-xyz). those need to be folded into the api records,
            // not added on top — otherwise we end up with a record per dom
            // turn AND a record per api message, doubling everything.
            //
            // preserve any live element refs by matching on chatgptMsgId.
            const liveByMsgId = new Map<string, ChatMessageRecord>();
            for (const r of accumulatedRef.current.values()) {
              if (r.chatgptMsgId) liveByMsgId.set(r.chatgptMsgId, r);
            }
            accumulatedRef.current.clear();

            for (const m of msgs) {
              const existing = liveByMsgId.get(m.id);
              const cleaned = cleanPreviewText(m.text);
              const preview = cleaned.slice(0, PREVIEW_CHAR_LIMIT);
              accumulatedRef.current.set(m.id, {
                id: m.id,
                role: m.role,
                textPreview: preview,
                fullTextLength: m.text.length,
                features: m.features,
                top: existing?.top ?? 0,
                height: existing?.height ?? 0,
                element: existing?.element,
                chatgptMsgId: m.id,
                domAnchor: existing?.domAnchor,
                order: m.order,
                absorbedMsgIds: m.absorbedMsgIds,
                searchText: cleaned.toLowerCase(),
              });
              // re-stamp the live element with the api id so subsequent dom
              // refreshes lookup by data-chatmap-id finds the right record.
              if (existing?.element) {
                existing.element.dataset.chatmapId = m.id;
              }
            }

            const seeded = Array.from(accumulatedRef.current.values()).sort(
              (a, b) => (a.order ?? 999999) - (b.order ?? 999999)
            );
            messagesRef.current = seeded;
            setMessages(seeded);
            const state: ConvCache = {
              markers: projectMarkers(seeded),
              lastUpdated: Date.now(),
              fullyScanned: true,
              offerDismissed: false,
            };
            setCacheState(state);
            setCacheLoaded(true);
            // persist so subsequent loads of the same conv are instant even
            // before the api call returns
            saveCache(currentConvId, {
              markers: state.markers,
              fullyScanned: true,
            });
          } catch (err) {
            // api failure is non-fatal — fall back to cache + scan path so
            // the user still gets a working rail (just without full coverage
            // until a dom walk or manual scan populates it).
            console.warn("[chatmap] api load failed, falling back to cache:", err);
            if (convIdRef.current !== currentConvId) return;
            loadCache(currentConvId).then(seedFromCache);
          }
        };

        const canUseApi =
          chatLoadMode === "api" && typeof adapter.loadConversation === "function";
        if (canUseApi) {
          seedFromApi();
        } else {
          loadCache(currentConvId).then(seedFromCache);
        }
      } else {
        setCacheLoaded(true);
      }
    }

    const records = buildRecords(adapter, root);

    // re-key any accumulated record whose dom node was rebuilt — react may
    // drop our stamped dataset attributes, which would produce a duplicate
    // marker. dedup priority: chatgptMsgId (canonical, used by api-seeded
    // records) first, then domAnchor (conversation-turn-N) for legacy/cache
    // stubs. when the dom mounts a matching turn we re-stamp it with the
    // existing record's id so the cached/api record adopts the live element.
    if (records.length > 0) {
      const msgIdToExistingId = new Map<string, string>();
      const anchorToExistingId = new Map<string, string>();
      for (const [id, r] of accumulatedRef.current) {
        if (r.chatgptMsgId) msgIdToExistingId.set(r.chatgptMsgId, id);
        // absorbed ids point to the same canonical record — two dom turns
        // sharing a logical response both dedup to the same id.
        if (r.absorbedMsgIds) {
          for (const aid of r.absorbedMsgIds) msgIdToExistingId.set(aid, id);
        }
        if (r.domAnchor) anchorToExistingId.set(r.domAnchor, id);
      }
      for (const fresh of records) {
        if (!fresh.element) continue;
        let existingId: string | undefined;
        if (fresh.chatgptMsgId) {
          existingId = msgIdToExistingId.get(fresh.chatgptMsgId);
        }
        if (!existingId && fresh.domAnchor) {
          existingId = anchorToExistingId.get(fresh.domAnchor);
        }
        const existing = accumulatedRef.current.get(existingId ?? fresh.id);
        // preserve the established order (the api chain position, when we
        // have one). the dom walk can only offer a parsed turn number — or,
        // on the current dom, a discovery timestamp — so letting it win
        // shifts markers when live records replace api-seeded ones. applies
        // whether or not the node was re-keyed: a node stamped on an earlier
        // pass would otherwise overwrite the api order with its own guess.
        if (existing && existing !== fresh && existing.order !== undefined) {
          fresh.order = existing.order;
          fresh.element.dataset.chatmapOrder = String(existing.order);
        }
        if (existingId && existingId !== fresh.id) {
          // re-stamp the live element with the original id so future scans match
          fresh.element.dataset.chatmapId = existingId;
          fresh.id = existingId;
          // carry canonical metadata so merged responses stay collapsed.
          // we keep the api-supplied preview/features (joined across the
          // absorbed parts) and the canonical chatgptMsgId so the lookup
          // map still finds this record on subsequent refreshes.
          if (existing) {
            fresh.chatgptMsgId = existing.chatgptMsgId;
            fresh.absorbedMsgIds = existing.absorbedMsgIds;
            fresh.textPreview = existing.textPreview;
            fresh.fullTextLength = existing.fullTextLength;
            fresh.features = existing.features;
            fresh.role = existing.role;
            // api text spans every absorbed part of a merged reply
            fresh.searchText = existing.searchText ?? fresh.searchText;
          }
          accumulatedRef.current.delete(existingId);
        }
      }
    }

    // update accumulated with latest data for currently rendered elements.
    // when two dom turns share a canonical id (merged response — preamble +
    // answer), keep the first walked element so click navigation lands at
    // the start of the response rather than mid-way through.
    const seenInWalk = new Set<string>();
    for (const r of records) {
      if (seenInWalk.has(r.id)) continue;
      seenInWalk.add(r.id);
      accumulatedRef.current.set(r.id, r);
    }

    // write back to cache (debounced). only stores records with a domAnchor
    // because cached-only stubs need a stable address to re-resolve later.
    if (convIdRef.current) {
      debouncedSaveRef.current();
    }

    // sort by turn order so history is always oldest-first. the record's own
    // `order` wins — it's the api chain position, or what the dom walk
    // assigned. the element dataset is only a fallback: the current dom has
    // no turn number to parse, so a stamp left on a node from an earlier
    // visit can be a discovery timestamp that sorts it past the newest turn.
    const orderOf = (r: ChatMessageRecord) => {
      if (r.order !== undefined) return r.order;
      const stamped = r.element?.dataset.chatmapOrder;
      return stamped !== undefined ? parseInt(stamped) : 999999;
    };
    const sorted = Array.from(accumulatedRef.current.values()).sort(
      (a, b) => orderOf(a) - orderOf(b)
    );

    // mark new messages unread if user isn't at the bottom
    const prevIds = new Set(messagesRef.current.map((m) => m.id));
    const appeared = sorted.filter((r) => !prevIds.has(r.id));
    if (appeared.length > 0 && !isNearBottom()) {
      setUnreadIds((prev) => {
        const next = new Set(prev);
        appeared.forEach((r) => next.add(r.id));
        return next;
      });
    }

    setScrollHeight(root.scrollHeight || 1);
    messagesRef.current = sorted;
    setMessages(sorted);
    setIsStreaming(isStreamingNow());
  }, [adapter]);

  const debouncedRefresh = useRef(debounce(refresh as () => void, DEBOUNCE_MS));

  useEffect(() => {
    debouncedRefresh.current = debounce(refresh as () => void, DEBOUNCE_MS);
  }, [refresh]);

  // debounced cache save. runs ~800ms after the last refresh so we batch
  // bursty mutation observer events into one storage write per stream of
  // user scrolling.
  const debouncedSaveRef = useRef(
    debounce(() => {
      const convId = convIdRef.current;
      if (!convId) return;
      const markers = projectMarkers(
        Array.from(accumulatedRef.current.values())
      );
      if (markers.length === 0) return;
      saveCache(convId, { markers });
    }, 800)
  );

  useEffect(() => {
    if (!adapter) return;

    refresh();

    const observer = new MutationObserver(() => {
      if (Date.now() < suppressUntilRef.current) return;
      debouncedRefresh.current();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    return () => observer.disconnect();
  }, [adapter, refresh]);

  // persist flag changes (fully scanned, offer dismissed) and reflect them
  // locally so the caller can re-render without an extra round trip.
  const markFullyScanned = useCallback(async () => {
    const convId = convIdRef.current;
    if (!convId) return;
    await saveCache(convId, { fullyScanned: true });
    setCacheState((prev) =>
      prev
        ? { ...prev, fullyScanned: true }
        : {
            markers: [],
            lastUpdated: Date.now(),
            fullyScanned: true,
            offerDismissed: false,
          }
    );
  }, []);

  const markOfferDismissed = useCallback(async () => {
    const convId = convIdRef.current;
    if (!convId) return;
    await saveCache(convId, { offerDismissed: true });
    setCacheState((prev) =>
      prev
        ? { ...prev, offerDismissed: true }
        : {
            markers: [],
            lastUpdated: Date.now(),
            fullyScanned: false,
            offerDismissed: true,
          }
    );
  }, []);

  return {
    messages,
    scrollHeight,
    isStreaming,
    unreadIds,
    markRead,
    suppressRefresh,
    cacheLoaded,
    cacheState,
    markFullyScanned,
    markOfferDismissed,
  };
}
