import { describe, it, expect } from "vitest";
import { safeColor } from "../shared/utils";
import { getConversationId } from "../storage/bookmarks";
import { pruneCaches } from "../storage/markerCache";
import type { ConvCache } from "../shared/types";

describe("safeColor", () => {
  it("passes plain css colors", () => {
    expect(safeColor("#ec4899", "x")).toBe("#ec4899");
    expect(safeColor("#fff", "x")).toBe("#fff");
    expect(safeColor("rgb(10, 20, 30)", "x")).toBe("rgb(10, 20, 30)");
    expect(safeColor("hsla(200, 50%, 40%, 0.5)", "x")).toBe("hsla(200, 50%, 40%, 0.5)");
  });

  it("rejects anything that could break out of an attribute or style", () => {
    expect(safeColor('#fff" onload="alert(1)', "x")).toBe("x");
    expect(safeColor("red;background:url(https://evil.example)", "x")).toBe("x");
    expect(safeColor("</svg><img src=x>", "x")).toBe("x");
    expect(safeColor(undefined, "x")).toBe("x");
  });
});

describe("getConversationId charset", () => {
  it("accepts chatgpt's uuid ids", () => {
    history.replaceState(null, "", "/c/68f1a2b3-4c5d-6e7f-8a9b-0c1d2e3f4a5b");
    expect(getConversationId()).toBe("68f1a2b3-4c5d-6e7f-8a9b-0c1d2e3f4a5b");
  });

  // the id goes into an authenticated api path — no traversal or encoding
  it("rejects ids with traversal or encoded characters", () => {
    history.replaceState(null, "", "/c/..%2F..%2Fapi%2Fauth");
    expect(getConversationId()).toBeNull();
    history.replaceState(null, "", "/c/abc.def");
    expect(getConversationId()).toBeNull();
  });
});

function cache(lastUpdated: number): ConvCache {
  return { markers: [], lastUpdated, fullyScanned: false, offerDismissed: false };
}

describe("pruneCaches", () => {
  it("leaves the cache alone under the cap", () => {
    const all = { a: cache(1), b: cache(2) };
    expect(pruneCaches(all, new Set(), 5)).toBe(all);
  });

  it("drops the least recently used chats over the cap", () => {
    const all = { a: cache(1), b: cache(2), c: cache(3), d: cache(4) };
    expect(Object.keys(pruneCaches(all, new Set(), 2)).sort()).toEqual(["c", "d"]);
  });

  // export reads bookmarked chats' cached text, so those must survive
  it("never drops a chat in the keep set", () => {
    const all = { a: cache(1), b: cache(2), c: cache(3), d: cache(4) };
    expect(Object.keys(pruneCaches(all, new Set(["a"]), 2)).sort()).toEqual(["a", "d"]);
  });
});
