import { describe, it, expect, beforeEach } from "vitest";
import { activeThread, activeMain, threadScope } from "../adapters/chatgptThread";

function thread(convId: string): HTMLElement {
  const c = document.createElement("div");
  c.className = "thread-scroll-container";
  const inner = document.createElement("div");
  inner.setAttribute("data-chatgpt-conversation-selection-target", convId);
  c.appendChild(inner);
  document.body.appendChild(c);
  return c;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("activeThread", () => {
  it("returns null with no thread", () => {
    expect(activeThread()).toBeNull();
  });

  it("returns the only thread", () => {
    const t = thread("a");
    expect(activeThread()).toBe(t);
  });

  // chatgpt leaves previously opened chats mounted ahead of the current one
  it("picks the thread for the conversation in the url over stale ones", () => {
    history.replaceState(null, "", "/c/current");
    thread("old-1");
    thread("old-2");
    const cur = thread("current");
    expect(activeThread()).toBe(cur);
  });

  it("picks the project conversation's thread", () => {
    history.replaceState(null, "", "/g/g-p-abc/c/current");
    thread("old");
    const cur = thread("current");
    expect(activeThread()).toBe(cur);
  });

  it("falls back to the last thread when none matches", () => {
    history.replaceState(null, "", "/");
    thread("x");
    const last = thread("y");
    expect(activeThread()).toBe(last);
  });
});

describe("threadScope", () => {
  it("is the document when there is no thread", () => {
    expect(threadScope()).toBe(document);
  });
});

describe("activeMain", () => {
  // stale chats each leave a <main> ahead of the open one
  it("returns the main that holds the open chat's thread", () => {
    history.replaceState(null, "", "/c/current");
    const stale = document.createElement("main");
    stale.appendChild(thread("old"));
    const cur = document.createElement("main");
    cur.appendChild(thread("current"));
    document.body.append(stale, cur);
    expect(activeMain()).toBe(cur);
  });
});
