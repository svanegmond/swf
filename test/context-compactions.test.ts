import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

describe("context_info compactions", () => {
  it("counts compactions beyond the first transcript page", async () => {
    const { app, factory } = await fauxApp();
    open.push(app);
    const pastFirstPage = 205;
    const compactionCount = 3;
    await factory.harness.commit(async (tx) => {
      const id = factory.root.id;
      for (let i = 0; i < pastFirstPage; i++) {
        await tx.appendEntry(id, { kind: "pi.user", model: [{ role: "user", content: `filler ${i}`, timestamp: Date.now() }] });
      }
      for (let i = 0; i < compactionCount; i++) {
        await tx.appendEntry(id, { kind: "pi.compaction", model: [] });
      }
    }, context);
    const info = await app.operations.callFromBrowser("context_info", {}) as { compactions: number };
    expect(info.compactions).toBe(compactionCount);
  });
});