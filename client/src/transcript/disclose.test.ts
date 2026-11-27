import { describe, expect, it } from "vitest";
import { thinkingPreview, toolOutcomeMarks } from "./disclose.tsx";

describe("toolOutcomeMarks", () => {
  it("formats single and multi outcomes", () => {
    expect(toolOutcomeMarks(1, 0)).toBe("✓");
    expect(toolOutcomeMarks(0, 1)).toBe("✗");
    expect(toolOutcomeMarks(9, 1)).toBe("✓9 · ✗1");
    expect(toolOutcomeMarks(0, 0)).toBe("");
  });
});

describe("thinkingPreview", () => {
  it("keeps the first two non-empty lines", () => {
    expect(thinkingPreview("alpha\nbeta\ngamma")).toBe("alpha\nbeta");
  });

  it("trims and drops blank lines", () => {
    expect(thinkingPreview("  one  \n\n  two  \n\nthree")).toBe("one\ntwo");
  });

  it("ellipsizes a long first line", () => {
    const long = "x".repeat(200);
    const out = thinkingPreview(long, 2, 40);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBe(40);
  });
});
