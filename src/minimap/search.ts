import type { ChatMessageRecord } from "../shared/types";

// split a query into lowercased terms; a message matches when it contains
// every term, in any order.
export function queryTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchesTerms(msg: ChatMessageRecord, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const hay = msg.searchText ?? msg.textPreview.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

// next index when cycling through `count` matches. -1 means nothing picked
// yet, so the first step forward lands on the first match and the first
// step back on the last.
export function cycleIndex(current: number, count: number, dir: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return dir === 1 ? 0 : count - 1;
  return (current + dir + count) % count;
}
