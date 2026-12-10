import { describe, it, expect } from "vitest";
import { queryTerms, matchesTerms, cycleIndex } from "../minimap/search";
import type { ChatMessageRecord } from "../shared/types";

function rec(preview: string, searchText?: string): ChatMessageRecord {
  return {
    id: "x",
    role: "assistant",
    textPreview: preview,
    searchText,
    fullTextLength: 0,
    features: [],
    top: 0,
    height: 0,
  };
}

describe("queryTerms", () => {
  it("lowercases and splits on whitespace", () => {
    expect(queryTerms("  Pricing   TIERS ")).toEqual(["pricing", "tiers"]);
  });

  it("is empty for a blank query", () => {
    expect(queryTerms("   ")).toEqual([]);
  });
});

describe("matchesTerms", () => {
  it("matches everything with no terms", () => {
    expect(matchesTerms(rec("anything"), [])).toBe(true);
  });

  it("searches the full text, not just the preview", () => {
    const m = rec("short preview", "short preview ... the migration plan shows up much later");
    expect(matchesTerms(m, ["migration"])).toBe(true);
  });

  it("requires every term, in any order", () => {
    const m = rec("", "a pricing tier for small teams");
    expect(matchesTerms(m, ["tier", "pricing"])).toBe(true);
    expect(matchesTerms(m, ["pricing", "enterprise"])).toBe(false);
  });

  it("falls back to the preview for cache-seeded records", () => {
    expect(matchesTerms(rec("Cached Preview Text"), ["preview"])).toBe(true);
  });
});

describe("cycleIndex", () => {
  it("starts at the first match going forward", () => {
    expect(cycleIndex(-1, 5, 1)).toBe(0);
  });

  it("starts at the last match going back", () => {
    expect(cycleIndex(-1, 5, -1)).toBe(4);
  });

  it("wraps in both directions", () => {
    expect(cycleIndex(4, 5, 1)).toBe(0);
    expect(cycleIndex(0, 5, -1)).toBe(4);
  });

  it("restarts when the match list shrank under the cursor", () => {
    expect(cycleIndex(7, 3, 1)).toBe(0);
  });

  it("is -1 with no matches", () => {
    expect(cycleIndex(2, 0, 1)).toBe(-1);
  });
});
