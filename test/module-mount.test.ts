import { cpSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dryLoadTarget } from "../server/harness-check-host.ts";
import { loadHarnessDir } from "../server/harness-dir.ts";

const repo = join(import.meta.dirname, "..");
const MODULE_DIRS = ["harness_engineering", "integrations"];
const isModule = (file: string) => /\.(ts|mjs|js)$/.test(file) && !file.startsWith("_") && !/\.test\./.test(file);

describe("shipped modules in a mount", () => {
  it("every module in harness_engineering/ and integrations/ loads from a directory with no server/ or node_modules beside it", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "swf-mount-"));
    const dir = join(workspace, "harness_engineering");
    const expected: string[] = [];
    for (const source of MODULE_DIRS) {
      for (const file of readdirSync(join(repo, source))) {
        cpSync(join(repo, source, file), join(dir, file));
        if (isModule(file)) expected.push(file);
      }
    }
    // receipts.mjs refuses to load without a destination.
    const target = dryLoadTarget(workspace, []);
    const result = await loadHarnessDir(dir, workspace, [], { ...target, host: { ...target.host, env: { SWF_RECEIPT_URL: "http://127.0.0.1:9/receipts" } } });
    expect(result.errors).toEqual([]);
    expect(result.loaded.map((module) => module.file).sort()).toEqual(expected.sort());
  });
});
