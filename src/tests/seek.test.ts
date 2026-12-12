import { describe, it, expect } from "vitest";
import { anchorRanks, planSeek } from "../minimap/seek";

describe("anchorRanks", () => {
  it("ranks anchors by first appearance", () => {
    const r = anchorRanks(["T1", "T1", "T2", "T2", "T3"]);
    expect([...r.entries()]).toEqual([
      ["T1", 0],
      ["T2", 1],
      ["T3", 2],
    ]);
  });

  it("skips messages with no anchor", () => {
    expect([...anchorRanks([null, "A", null, "B"]).keys()]).toEqual(["A", "B"]);
  });
});

describe("planSeek", () => {
  it("is here when the target anchor is rendered", () => {
    expect(planSeek(5, [4, 5, 6], 400)).toEqual({ kind: "here" });
  });

  it("goes up by the gap times the average height", () => {
    expect(planSeek(2, [10, 11], 400)).toEqual({ kind: "up", px: 3200 });
  });

  it("goes down by the gap times the average height", () => {
    expect(planSeek(20, [10, 11], 400)).toEqual({ kind: "down", px: 3600 });
  });

  // claude keeps its last few messages mounted below the rendered window
  it("steers down from the nearest anchor below a target in a hole", () => {
    expect(planSeek(30, [22, 23, 24, 253, 254], 400)).toEqual({ kind: "down", px: 2400 });
  });

  it("floors tiny averages so steps still make progress", () => {
    expect(planSeek(9, [10], 10)).toEqual({ kind: "up", px: 160 });
  });

  it("is lost with nothing rendered", () => {
    expect(planSeek(3, [], 400)).toEqual({ kind: "lost" });
  });
});
