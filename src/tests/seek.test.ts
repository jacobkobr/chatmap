import { describe, it, expect } from "vitest";
import { turnOrdinals, turnKeyFor, planSeek } from "../minimap/seek";
import type { ChatMessageRecord } from "../shared/types";

function rec(id: string, role: "user" | "assistant", gid?: string): ChatMessageRecord {
  return {
    id,
    role,
    chatgptMsgId: gid,
    textPreview: "",
    fullTextLength: 0,
    features: [],
    top: 0,
    height: 0,
  };
}

const msgs = [
  rec("u1", "user", "U1"),
  rec("a1", "assistant", "A1"),
  rec("u2", "user", "U2"),
  rec("a2", "assistant", "A2"),
  rec("a2b", "assistant", "A2B"),
  rec("u3", "user", "U3"),
];

describe("turnOrdinals", () => {
  it("numbers turns by their opening user message", () => {
    const o = turnOrdinals(msgs);
    expect([...o.entries()]).toEqual([
      ["U1", 0],
      ["U2", 1],
      ["U3", 2],
    ]);
  });

  it("skips user records without a chatgpt id", () => {
    const o = turnOrdinals([rec("x", "user"), ...msgs]);
    expect(o.get("U1")).toBe(0);
  });
});

describe("turnKeyFor", () => {
  it("returns a user message's own id", () => {
    expect(turnKeyFor(msgs, msgs[2])).toBe("U2");
  });

  it("returns the preceding user id for assistant replies", () => {
    expect(turnKeyFor(msgs, msgs[1])).toBe("U1");
    expect(turnKeyFor(msgs, msgs[4])).toBe("U2");
  });

  it("returns null when nothing precedes the message", () => {
    expect(turnKeyFor([rec("a0", "assistant", "A0")], rec("a0", "assistant"))).toBeNull();
  });

  it("returns null for a message not in the list", () => {
    expect(turnKeyFor(msgs, rec("zz", "user", "ZZ"))).toBeNull();
  });
});

describe("planSeek", () => {
  it("is here when the target turn is rendered", () => {
    expect(planSeek(5, [4, 5, 6], 400)).toEqual({ kind: "here" });
  });

  it("goes up by the turn gap times the average height", () => {
    expect(planSeek(2, [10, 11], 400)).toEqual({ kind: "up", px: 3200 });
  });

  it("goes down by the turn gap times the average height", () => {
    expect(planSeek(20, [10, 11], 400)).toEqual({ kind: "down", px: 3600 });
  });

  it("floors tiny averages so steps still make progress", () => {
    expect(planSeek(9, [10], 10)).toEqual({ kind: "up", px: 160 });
  });

  it("is lost with nothing rendered", () => {
    expect(planSeek(3, [], 400)).toEqual({ kind: "lost" });
  });
});
