import type { CachedMarker, ConvCache } from "../shared/types";
import { MARKER_CACHE_STORAGE_KEY, BOOKMARKS_STORAGE_KEY } from "../shared/constants";
import { isExtensionAlive } from "../shared/extensionContext";
import { siteForHost } from "../shared/sites";

type CacheMap = Record<string, ConvCache>;

// the cache holds message previews for every visited chat and shares the
// 10mb chrome.storage.local quota with bookmarks — left unbounded it both
// keeps chat snippets around forever and eventually makes bookmark saves
// fail. keep the most recently used chats, plus any chat with bookmarks
// (export reads their cached text).
export const MAX_CACHED_CONVERSATIONS = 100;

export function pruneCaches(
  all: CacheMap,
  keep: Set<string>,
  max = MAX_CACHED_CONVERSATIONS
): CacheMap {
  const ids = Object.keys(all);
  if (ids.length <= max) return all;
  const evictable = ids
    .filter((id) => !keep.has(id))
    .sort((a, b) => all[a].lastUpdated - all[b].lastUpdated);
  const excess = ids.length - max;
  const out = { ...all };
  for (const id of evictable.slice(0, excess)) delete out[id];
  return out;
}

// load every cached conversation. used by the export flow to surface every
// chat that has bookmarks, not just the currently-open one.
export async function loadAllCaches(): Promise<CacheMap> {
  if (!isExtensionAlive()) return {};
  return new Promise((resolve) => {
    chrome.storage.local.get(MARKER_CACHE_STORAGE_KEY, (result) => {
      resolve((result[MARKER_CACHE_STORAGE_KEY] as CacheMap) ?? {});
    });
  });
}

// load the cache entry for a single conversation. returns null when nothing
// has been stored for it yet — caller treats that as a fresh chat.
export async function loadCache(convId: string): Promise<ConvCache | null> {
  if (!isExtensionAlive()) return null;
  return new Promise((resolve) => {
    chrome.storage.local.get(MARKER_CACHE_STORAGE_KEY, (result) => {
      const all = (result[MARKER_CACHE_STORAGE_KEY] as CacheMap) ?? {};
      resolve(all[convId] ?? null);
    });
  });
}

// merge-patch a conversation's cache entry. always bumps lastUpdated. unset
// fields fall back to defaults so a partial patch never wipes existing data.
export async function saveCache(
  convId: string,
  patch: Partial<ConvCache>
): Promise<void> {
  if (!isExtensionAlive()) return;
  return new Promise((resolve) => {
    chrome.storage.local.get([MARKER_CACHE_STORAGE_KEY, BOOKMARKS_STORAGE_KEY], (result) => {
      const all = (result[MARKER_CACHE_STORAGE_KEY] as CacheMap) ?? {};
      const prev = all[convId] ?? {
        markers: [],
        lastUpdated: 0,
        fullyScanned: false,
        offerDismissed: false,
      };
      all[convId] = {
        ...prev,
        ...patch,
        site: siteForHost(location.hostname) ?? prev.site,
        lastUpdated: Date.now(),
      };
      // bookmark keys are `${convId}|${anchor}`
      const keep = new Set<string>([convId]);
      for (const k of Object.keys(result[BOOKMARKS_STORAGE_KEY] ?? {})) {
        keep.add(k.split("|")[0]);
      }
      chrome.storage.local.set(
        { [MARKER_CACHE_STORAGE_KEY]: pruneCaches(all, keep) },
        () => resolve()
      );
    });
  });
}

// convenience: project a list of records into the storage shape. records
// need either a domAnchor (conversation-turn-N) or a chatgptMsgId so they
// can be re-resolved when the dom mounts later — drop ones with neither.
export function projectMarkers(
  records: {
    id: string;
    role: CachedMarker["role"];
    textPreview: string;
    fullTextLength: number;
    features: CachedMarker["features"];
    domAnchor?: string;
    chatgptMsgId?: string;
    order?: number;
    absorbedMsgIds?: string[];
  }[]
): CachedMarker[] {
  return records
    .filter((r) => !!r.domAnchor || !!r.chatgptMsgId)
    .map((r) => ({
      id: r.id,
      role: r.role,
      textPreview: r.textPreview,
      fullTextLength: r.fullTextLength,
      features: r.features,
      domAnchor: r.domAnchor ?? "",
      chatgptMsgId: r.chatgptMsgId,
      order: r.order ?? 0,
      absorbedMsgIds: r.absorbedMsgIds,
    }));
}
