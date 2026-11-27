import { describe, expect, it } from "vitest";
import { NARROW_MAX_WIDTH } from "../client/src/layout.ts";
import { uiState } from "../client/src/uistate.ts";

describe("narrow layout", () => {
  it("defaults to focus and remembers the last pick", () => {
    expect(NARROW_MAX_WIDTH).toBe(720);
    expect(uiState.get().narrowPanel).toBe("focus");
    uiState.setNarrowPanel("lists");
    expect(uiState.get().narrowPanel).toBe("lists");
    uiState.setNarrowPanel("agent");
    expect(uiState.get().narrowPanel).toBe("agent");
    uiState.setNarrowPanel("focus");
    expect(uiState.get().narrowPanel).toBe("focus");
  });
});
