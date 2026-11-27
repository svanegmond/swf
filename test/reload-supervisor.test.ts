import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readSentinel } from "../server/extensions/reload.ts";
import { CODE_ROOT } from "../server/paths.ts";
import { cleanup, fixture, supervisedReplay } from "./reload-fixture.ts";

describe("reload gate: supervisor replay", () => {
  it("immutable hosted supervisor clears stale build errors, preserves the shipped UI, and skips source builds", async () => {
    const f = await fixture(undefined, undefined, true);
    writeFileSync(f.paths.buildErrorLog, "stale development build failure");
    writeFileSync(join(f.codeRoot, "vite.config.mjs"), `export default {
      plugins: [{ name: "supervisor-failure", configResolved(config) {
        if (config.build.outDir.endsWith("dist.tmp")) throw new Error("must not build hosted source");
      } }],
    };`);
    await f.reload();
    await vi.waitFor(() => expect(f.exited()).toBe(0), { timeout: 60_000 });
    const results = await supervisedReplay(f, false, true);
    expect(existsSync(f.paths.buildErrorLog)).toBe(false);
    expect(readFileSync(join(f.codeRoot, "client", "dist", "index.html"), "utf8")).toBe("old served UI");
    expect(JSON.stringify(results)).toContain("Reloaded:");
  }, 90_000);
  it("reports a failed supervisor build after successful preflight on durable replay", async () => {
    const f = await fixture(undefined, undefined, true);
    writeFileSync(join(f.codeRoot, "vite.config.mjs"), `export default {
      plugins: [{ name: "supervisor-failure", configResolved(config) {
        if (config.build.outDir.endsWith("dist.tmp")) throw new Error("supervisor-only failure HOST_SECRET=must-not-reach-agent");
      } }],
    };`);
    await f.reload();
    await vi.waitFor(() => expect(f.exited()).toBe(0), { timeout: 60_000 });
    expect(readSentinel(f.paths.reloadSentinel)?.state).toBe("requested");
    const results = await supervisedReplay(f);
    expect(existsSync(f.paths.buildErrorLog)).toBe(true);
    expect(readFileSync(join(f.codeRoot, "client", "dist", "index.html"), "utf8")).toBe("old served UI");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ isError: true });
    expect(JSON.stringify(results)).toContain("supervisor");
    expect(JSON.stringify(results)).toContain(".swf/build-error.log");
    expect(JSON.stringify(results)).not.toContain("must-not-reach-agent");
    expect(JSON.stringify(results)).not.toContain("Reloaded:");
  }, 90_000);
});

describe("reload gate: supervisor after a boot that keeps crashing", () => {
  it("logs the hint, retries a bounded number of times, and exits non-zero", async () => {
    const f = await fixture();
    const { codeRoot } = f;
    mkdirSync(join(codeRoot, "scripts"), { recursive: true });
    mkdirSync(join(codeRoot, "server"), { recursive: true });
    copyFileSync(join(CODE_ROOT, "scripts", "supervise.mjs"), join(codeRoot, "scripts", "supervise.mjs"));
    writeFileSync(join(codeRoot, "server", "index.ts"), "process.exit(1);");
    const supervisor = spawn(process.execPath, [join(codeRoot, "scripts", "supervise.mjs")], {
      cwd: codeRoot,
      env: { PATH: process.env.PATH, SWF_ROOT: f.paths.workspace, PORT: "0", SWF_MAX_RAPID_CRASHES: "3" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    supervisor.stdout.on("data", (chunk) => { output += chunk; });
    supervisor.stderr.on("data", (chunk) => { output += chunk; });
    const exited = new Promise<number | null>((resolve) => supervisor.once("exit", (code) => resolve(code)));
    cleanup(async () => {
      if (supervisor.exitCode === null) supervisor.kill("SIGTERM");
      await exited;
    });
    const exitCode = await exited;
    expect(exitCode).toBe(1);
    expect(output).toContain("npm run doctor");
    expect(output.match(/relaunching/g)).toHaveLength(2);
  }, 90_000);
});
