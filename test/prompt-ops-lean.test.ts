import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const BUDGET_BYTES = 32 * 1024;

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

describe("prompt ops lean defaults", () => {
  it("defaults stay under 32KB on a typical factory fixture", async () => {
    const { app, dir: ws } = await fauxApp(
      {},
      {
        files: {
          "SYSTEM_PROMPT.md": `WORKSPACE RULE\n\n${"line ".repeat(400)}\n\n<!-- section: extra -->\n${"INLINE ".repeat(200)}\n`,
          "AGENTS.md": "<!-- agent: must-know -->\nUse bd.\n<!-- /agent -->",
        },
      },
    );
    open.push(app);
    mkdirSync(join(ws, ".swf", "snippets"), { recursive: true });
    writeFileSync(join(ws, ".swf", "snippets", "file-one.md"), `${"FILE-SNIPPET ".repeat(120)}\n`);
    writeFileSync(join(ws, ".swf", "snippets", "file-two.md"), `${"OTHER ".repeat(80)}\n`);

    const promptRead = await app.operations.callFromBrowser("prompt_read", {});
    const promptsList = await app.operations.callFromBrowser("prompts_list", {});
    const settingsPath = await app.operations.callFromBrowser("prompts_list", { detail: true });
    const snippets = await app.operations.callFromBrowser("snippets_list", {});

    expect(bytes(promptRead)).toBeLessThanOrEqual(BUDGET_BYTES);
    expect(bytes(promptsList)).toBeLessThanOrEqual(BUDGET_BYTES);
    expect((promptRead as { text: string }).text).toContain("WORKSPACE RULE");
    expect((promptRead as { base?: string; rendered?: string }).base).toBeUndefined();
    expect((promptRead as { rendered?: string }).rendered).toBeUndefined();
    expect((promptsList as { layers: { renderedText?: string }[] }).layers.every((layer) => layer.renderedText === undefined)).toBe(true);
    expect((promptsList as { layers: { templateChars: number }[] }).layers.every((layer) => layer.templateChars > 0)).toBe(true);
    expect((settingsPath as { layers: { rawTemplate: string }[] }).layers.some((layer) => layer.rawTemplate.length > 0)).toBe(true);
    expect((snippets as { snippets: { source: string; name: string }[] }).snippets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "extra", source: "inline" }),
        expect.objectContaining({ name: "file-one", source: "file" }),
      ]),
    );
  });
});