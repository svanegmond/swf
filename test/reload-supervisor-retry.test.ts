import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readSentinel } from "../server/extensions/reload.ts";
import { fixture, supervisedReplay } from "./reload-fixture.ts";

describe("reload gate: supervisor replay after a retried build", () => {
  it("a crash after boot marking followed by a successful supervisor build reports success and drops the failed attempt's error log", async () => {
    const f = await fixture(undefined, undefined, true);
    writeFileSync(join(f.codeRoot, "vite.config.mjs"), `
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      export default {
        plugins: [{ name: "retry-success", configResolved(config) {
          if (!config.build.outDir.endsWith("dist.tmp")) return;
          const attempts = existsSync("build-attempts") ? Number(readFileSync("build-attempts", "utf8")) + 1 : 1;
          writeFileSync("build-attempts", String(attempts));
          if (attempts === 1) throw new Error("first supervisor build failed");
        } }],
      };
    `);
    await f.reload();
    await vi.waitFor(() => expect(f.exited()).toBe(0), { timeout: 60_000 });
    const results = await supervisedReplay(f, true);
    expect(readFileSync(join(f.codeRoot, "build-attempts"), "utf8")).toBe("2");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ isError: false });
    expect(JSON.stringify(results)).toContain("Reloaded:");
    expect(readSentinel(f.paths.reloadSentinel)?.state).toBe("done");
    expect(existsSync(f.paths.buildErrorLog)).toBe(false);
    expect(readFileSync(join(f.codeRoot, "client", "dist", "index.html"), "utf8")).toContain("new UI");
  }, 90_000);
});
