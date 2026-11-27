import type { TranscriptItem } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { latestAnswer } from "./conversation-nav.ts";

const entry = (id: number, kind: string, extra: Record<string, unknown> = {}) => ({ kind: "entry", entry: { id, kind, ...extra } }) as unknown as TranscriptItem;
const answer = (id: number, text: string, stopReason = "stop") => entry(id, "pi.assistant", { model: [{ role: "assistant", stopReason, content: [{ type: "text", text }] }] });
const toolStep = (id: number) => entry(id, "pi.assistant", { model: [{ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "c", name: "bash", arguments: {} }] }] });

describe("latestAnswer", () => {
  it("takes the newest completed answer after the branch prompt, never an inherited one", () => {
    const inherited = [entry(1, "pi.user"), answer(2, "source answer"), entry(10, "pi.user")];
    expect(latestAnswer(inherited, 10)).toBe("");
    expect(latestAnswer([...inherited, answer(11, "first"), answer(13, "  second  "), toolStep(14), answer(15, "cut", "aborted"), answer(16, "  ")], 10)).toBe("second");
  });
});
