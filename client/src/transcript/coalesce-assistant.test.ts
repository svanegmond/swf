import { describe, expect, it } from "vitest";
import {
  coalesceTranscriptItems,
  consolidateAssistantBlocks,
  isToolOnlyAssistantEntry,
  toolGroupShown,
} from "./coalesce-assistant.ts";
import { formatExitDiag, stripHarnessFooter, toolDiagnostics, toolExtraArgs, toolPrimaryText } from "./render-shared.tsx";

describe("toolPrimaryText", () => {
  it("returns the command as plain text, never JSON", () => {
    const command = 'echo "hi" && ls /tmp';
    expect(toolPrimaryText({ command })).toBe(command);
    expect(toolPrimaryText({ command })).not.toContain("{");
    expect(toolPrimaryText({ path: "a.ts", offset: 1 })).toBe("a.ts");
  });
});

describe("toolDiagnostics", () => {
  it("reads code and message from entry data or the live slot", () => {
    expect(
      toolDiagnostics({
        data: { diagnostics: [{ severity: "error", code: "exit_code", message: "Command exited with code 1" }] },
      }),
    ).toEqual([{ severity: "error", message: "Command exited with code 1", code: "exit_code" }]);
    expect(toolDiagnostics(undefined, { diagnostics: [{ severity: "info", message: "Full output: /tmp/x" }] })).toEqual([
      { severity: "info", message: "Full output: /tmp/x" },
    ]);
    expect(toolDiagnostics({ data: {} })).toEqual([]);
  });
});

describe("stripHarnessFooter", () => {
  it("removes the appended harness diagnostics block", () => {
    const body = "stdout line\n<harness>\n[error] Command exited with code 1\n</harness>\n";
    expect(stripHarnessFooter(body)).toBe("stdout line");
  });
});

describe("formatExitDiag", () => {
  it("drops Command exited with code prose", () => {
    expect(formatExitDiag({ severity: "error", code: "exit_code", message: "Command exited with code 1" })).toBe(
      "exit_code 1",
    );
    expect(formatExitDiag({ severity: "error", code: "tool_error", message: "ENOENT: missing" })).toBe(
      "tool_error: ENOENT: missing",
    );
  });
});


describe("toolGroupShown", () => {
  it("keeps live and completed groups collapsed by default while respecting user choice", () => {
    expect(toolGroupShown(null)).toBe(false);
    expect(toolGroupShown(false)).toBe(false);
    expect(toolGroupShown(true)).toBe(true);
  });
});

const bash = (id: string) => ({ type: "toolCall", id, name: "bash", arguments: {} });
const read = (id: string) => ({ type: "toolCall", id, name: "read", arguments: {} });
const think = (thinking: string) => ({ type: "thinking", thinking });
const text = (value: string) => ({ type: "text", text: value });

describe("consolidateAssistantBlocks", () => {
  it("merges thinking and keeps all tools in one contiguous run before text", () => {
    const out = consolidateAssistantBlocks([
      think("a"),
      bash("1"),
      think("b"),
      read("2"),
      text("done"),
    ]);
    expect(out.map((block) => block.type)).toEqual(["thinking", "toolCall", "toolCall", "text"]);
    expect(out[0]).toMatchObject({ type: "thinking", thinking: "a\n\nb" });
    expect(out[1]).toMatchObject({ id: "1", name: "bash" });
    expect(out[2]).toMatchObject({ id: "2", name: "read" });
    expect(out[3]).toMatchObject({ text: "done" });
  });

  it("drops empty thinking and text", () => {
    expect(consolidateAssistantBlocks([think("  "), text(""), bash("1")])).toEqual([bash("1")]);
  });
});

describe("coalesceTranscriptItems", () => {
  function assistant(id: number, content: unknown[], model = "qwen/qwen3.5-27b") {
    return {
      kind: "entry" as const,
      entry: { id, kind: "pi.assistant", model: [{ role: "assistant", model, content }] },
    };
  }
  function toolResult(id: number, toolCallId: string) {
    return {
      kind: "entry" as const,
      entry: { id, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId, content: [] }] },
    };
  }

  it("folds consecutive thinking+tool assistant turns into one run", () => {
    const items = [
      assistant(1, [think("one"), bash("a")]),
      toolResult(2, "a"),
      assistant(3, [think("two"), read("b")]),
      toolResult(4, "b"),
      assistant(5, [think("three"), bash("c")]),
    ];
    const showWho = new Map<number, boolean>([[1, true], [3, false], [5, false]]);
    const rows = coalesceTranscriptItems(items, showWho);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "assistant-run", id: 1, showWho: true });
    if (rows[0]?.kind !== "assistant-run") throw new Error("expected run");
    expect(rows[0].entries.map((entry) => entry.id)).toEqual([1, 3, 5]);
    expect(rows[0].blocks.filter((block) => block.type === "thinking")).toHaveLength(1);
    expect(rows[0].blocks.filter((block) => block.type === "toolCall")).toHaveLength(3);
    expect(rows[0].blocks[0]).toMatchObject({ thinking: "one\n\ntwo\n\nthree" });
  });

  it("does not fold across a text reply", () => {
    const items = [
      assistant(1, [think("a"), bash("1")]),
      toolResult(2, "1"),
      assistant(3, [text("hello")]),
      assistant(4, [think("b"), bash("2")]),
    ];
    const rows = coalesceTranscriptItems(items, new Map());
    expect(rows.map((row) => row.kind)).toEqual(["assistant-run", "item", "assistant-run"]);
  });

  it("isToolOnlyAssistantEntry rejects failed turns", () => {
    expect(
      isToolOnlyAssistantEntry({
        kind: "pi.assistant",
        model: [{ role: "assistant", stopReason: "error", content: [bash("1")] }],
      }),
    ).toBe(false);
  });
});
describe("toolExtraArgs", () => {
  it("keeps the fields the primary text drops", () => {
    expect(toolExtraArgs({ conv: "root", query: '{"order":"descending"}', limit: 2 })).toBe('{\n  "conv": "root",\n  "limit": 2\n}');
    expect(toolExtraArgs({ conv: 3, nonce: "n" })).toBe('{\n  "conv": 3\n}');
  });
  it("is empty when the primary text shows every field", () => {
    expect(toolExtraArgs({ command: "ls" })).toBe("");
    expect(toolExtraArgs({ a: "x", b: "y" })).toBe("");
    expect(toolExtraArgs("raw")).toBe("");
  });
});
