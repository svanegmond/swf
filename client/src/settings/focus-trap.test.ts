import { describe, expect, it } from "vitest";
import { trapTarget } from "./focus-trap.ts";

describe("settings dialog focus trap", () => {
  const dialog = "dialog";
  const items = ["context", "model", "close"];

  it("wraps Tab from the last control to the first", () => {
    expect(trapTarget(items, "close", false)).toBe("context");
  });

  it("wraps Shift+Tab from the first control and from the dialog itself to the last", () => {
    expect(trapTarget(items, "context", true)).toBe("close");
    expect(trapTarget(items, dialog, true)).toBe("close");
  });

  it("leaves Tab order alone between inner controls", () => {
    expect(trapTarget(items, "model", false)).toBeUndefined();
    expect(trapTarget(items, "model", true)).toBeUndefined();
  });
});
