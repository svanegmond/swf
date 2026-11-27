import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fixture, supervisedReplay } from "./reload-fixture.ts";

describe("reload gate: supervisor replay keeps its result", () => {
  it("keeps a completed durable result unchanged across a later failed supervisor build", async () => {
    const f = await fixture(undefined, undefined, true);
    await f.reload();
    await vi.waitFor(() => expect(f.exited()).toBe(0), { timeout: 60_000 });
    const first = await supervisedReplay(f);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ isError: false });
    writeFileSync(join(f.codeRoot, "vite.config.mjs"), `export default {
      plugins: [{ name: "later-failure", configResolved() { throw new Error("later unrelated failure"); } }],
    };`);
    const second = await supervisedReplay(f);
    expect(existsSync(f.paths.buildErrorLog)).toBe(true);
    expect(second).toEqual(first);
  }, 90_000);
});
