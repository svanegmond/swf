import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CODE_ROOT } from "../server/paths.ts";

describe("npm run init", () => {
  it("writes the workspace stub and keeps an existing prompt", () => {
    const scratch = mkdtempSync(join(tmpdir(), "swf-init-"));
    const dir = join(scratch, "ws");
    const init = () => spawnSync("node", [join(CODE_ROOT, "scripts", "init.mjs"), dir], { encoding: "utf8", timeout: 10_000 });
    try {
      expect(init().status).toBe(0);
      expect(readFileSync(join(dir, "SYSTEM_PROMPT.md"), "utf8")).toBe(readFileSync(join(CODE_ROOT, "templates", "default", "SYSTEM_PROMPT.md"), "utf8"));
      expect(existsSync(join(dir, "pages", "welcome.md"))).toBe(true);
      writeFileSync(join(dir, "SYSTEM_PROMPT.md"), "My workspace additions.\n");
      expect(init().status).toBe(0);
      expect(readFileSync(join(dir, "SYSTEM_PROMPT.md"), "utf8")).toBe("My workspace additions.\n");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
