import { describe, it, expect } from "vitest";
import claudeAdapter, { parseConversation } from "../adapters/claude";

const msg = (
  uuid: string,
  sender: string,
  parent: string | undefined,
  content: { type: string; [k: string]: unknown }[],
  extra: object = {}
) => ({
  uuid,
  sender,
  parent_message_uuid: parent,
  content,
  ...extra,
});

describe("parseConversation", () => {
  it("follows the active branch from the current leaf", () => {
    const out = parseConversation({
      current_leaf_message_uuid: "a2",
      chat_messages: [
        msg("u1", "human", undefined, [{ type: "text", text: "first" }]),
        msg("a1", "assistant", "u1", [{ type: "text", text: "old reply" }]),
        // a retry of the same prompt — the one the page shows
        msg("a2", "assistant", "u1", [{ type: "text", text: "new reply" }]),
      ],
    });
    expect(out.map((m) => [m.id, m.role, m.text, m.order])).toEqual([
      ["u1", "user", "first", 1],
      ["a2", "assistant", "new reply", 2],
    ]);
  });

  it("keeps only visible text, not thinking", () => {
    const [m] = parseConversation({
      current_leaf_message_uuid: "a",
      chat_messages: [
        msg("a", "assistant", undefined, [
          { type: "thinking", thinking: "hmm" },
          { type: "text", text: "answer" },
        ]),
      ],
    });
    expect(m.text).toBe("answer");
  });

  // tool-only replies still render their output on the page
  it("keeps a reply made only of tool calls, previewed by the tool output", () => {
    const [m] = parseConversation({
      current_leaf_message_uuid: "a",
      chat_messages: [
        msg("a", "assistant", undefined, [
          { type: "tool_use", message: "Creating file" },
          { type: "tool_result", content: [{ type: "text", text: "quiz.md created" }] },
        ]),
      ],
    });
    expect(m.text).toBe("quiz.md created");
  });

  it("labels an image-only message", () => {
    const [m] = parseConversation({
      current_leaf_message_uuid: "u",
      chat_messages: [msg("u", "human", undefined, [{ type: "text", text: "" }], { files: [{}] })],
    });
    expect(m.text).toBe("[image]");
    expect(m.features).toContain("image");
  });

  it("drops a reply with no content at all", () => {
    expect(
      parseConversation({
        current_leaf_message_uuid: "a",
        chat_messages: [msg("a", "assistant", undefined, [])],
      })
    ).toEqual([]);
  });
});

describe("claudeAdapter.getMessageText", () => {
  // claude keeps a screen-reader copy and the thinking summary inside the
  // reply, both flagged data-find-omitted
  it("leaves out the screen-reader copy and the thinking summary", () => {
    const row = document.createElement("article");
    row.setAttribute("data-transcript-row", "");
    row.innerHTML =
      '<div data-testid="assistant-message">' +
      '<h3 class="sr-only" data-find-omitted>Claude responded: A map helps</h3>' +
      '<div><div data-testid="TurnStatus" data-find-omitted><span>Weighing the question</span></div>' +
      "<p>A map helps because a long chat is hard to scan.</p></div></div>";
    expect(claudeAdapter.getMessageText(row)).toBe("A map helps because a long chat is hard to scan.");
  });
});
