import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectFacts, workspaceBase } from "../server/extensions/factory.ts";
import { CODE_ROOT } from "../server/paths.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

const dir = (agents?: string) => {
  const path = mkdtempSync(join(tmpdir(), "swf-prompt-"));
  if (agents !== undefined) writeFileSync(join(path, "AGENTS.md"), agents);
  return path;
};

const PROTOCOL = "## Self-modification protocol";

describe("workspaceBase", () => {
  it("tells a mount where the source is and that read may reach the install", () => {
    const text = workspaceBase(dir(), CODE_ROOT);
    expect(text).toContain(`\`${CODE_ROOT}\``);
    expect(text).toContain(join(CODE_ROOT, "docs", "repo-orient", "codebase-map.md"));
    expect(text).toContain("File tools may `read` under that install");
    expect(text).toContain(PROTOCOL);
    expect(text).not.toContain("{{");
  });

  it("tells a mint the source is its own and includes the self-modification protocol", () => {
    const text = workspaceBase(CODE_ROOT, CODE_ROOT);
    expect(text).toContain("`docs/repo-orient/codebase-map.md`");
    expect(text).toContain(PROTOCOL);
    expect(text).not.toContain(CODE_ROOT);
    expect(text).not.toContain("self-mod-source");
    expect(text).not.toContain("{{");
  });

  it("omits the self-modification protocol on an immutable mount", () => {
    const code = dir();
    writeFileSync(join(code, ".swf-immutable"), "");
    mkdirSync(join(code, "docs", "repo-orient"), { recursive: true });
    writeFileSync(join(code, "docs", "repo-orient", "codebase-map.md"), "# map\n");
    const text = workspaceBase(dir(), code);
    expect(text).toContain("File tools may `read` under that install");
    expect(text).toContain(join(code, "docs", "repo-orient", "codebase-map.md"));
    expect(text).not.toContain(PROTOCOL);
    expect(text).not.toContain("git reset --hard");
    expect(text).not.toContain("{{");
  });

  it("omits the self-modification protocol on an immutable mint", () => {
    const code = dir();
    writeFileSync(join(code, ".swf-immutable"), "");
    mkdirSync(join(code, "docs", "repo-orient"), { recursive: true });
    writeFileSync(join(code, "docs", "repo-orient", "codebase-map.md"), "# map\n");
    const text = workspaceBase(code, code);
    expect(text).toContain("`docs/repo-orient/codebase-map.md`");
    expect(text).toContain("both are your own source, in the workspace");
    expect(text).not.toContain(PROTOCOL);
    expect(text).not.toContain("git reset --hard");
    expect(text).not.toContain("self-mod-source");
    expect(text).not.toContain("{{");
  });

  it("does not point a mount at a map the install does not ship", () => {
    const text = workspaceBase(dir(), dir());
    expect(text).not.toContain("codebase-map.md");
  });
});

describe("projectFacts", () => {
  it("pushes only the marked block", () => {
    const root = dir("# Agents\n\nlong reference\n\n<!-- agent: must-know -->\nBeads (`bd`) is the tracker.\n<!-- /agent -->\n\nmore reference\n");
    expect(projectFacts(root)).toBe(`## Project facts (${join(root, "AGENTS.md")})\n\nBeads (\`bd\`) is the tracker.`);
  });

  it("points at the file when there is no usable block, and never pushes the whole file", () => {
    const root = dir("# Agents\n\nSECRET-LONG-BODY\n");
    const text = projectFacts(root);
    expect(text).toContain(join(root, "AGENTS.md"));
    expect(text).not.toContain("SECRET-LONG-BODY");
    expect(text.split("\n")).toHaveLength(1);
    expect(projectFacts(dir("<!-- agent: must-know -->\nlost"))).not.toContain("lost");
  });

  it("is empty with no AGENTS.md anywhere", () => {
    expect(projectFacts(dir(), dir())).toBe("");
  });

  it("reads the workspace root, then a differing cwd, and a shared directory once even through a symlink", () => {
    const root = dir("<!-- agent: must-know -->\nROOT FACT\n<!-- /agent -->");
    const cwd = dir("<!-- agent: must-know -->\nCWD FACT\n<!-- /agent -->");
    const text = projectFacts(root, cwd);
    expect(text.indexOf("ROOT FACT")).toBeGreaterThan(-1);
    expect(text.indexOf("CWD FACT")).toBeGreaterThan(text.indexOf("ROOT FACT"));
    const link = join(dir(), "link");
    symlinkSync(root, link);
    expect(projectFacts(root, root)).toBe(projectFacts(root));
    expect(projectFacts(root, link)).toBe(projectFacts(root));
  });
});

describe("rendered prompt", () => {
  it("is the base, then workspace additions, snippets, then project facts, the same on every read", async () => {
    const { app, dir: ws } = await fauxApp({}, {
      files: { "SYSTEM_PROMPT.md": "WORKSPACE RULE\n\n<!-- section: extra -->\nEXTRA SNIPPET\n", "AGENTS.md": "<!-- agent: must-know -->\nUse bd.\n<!-- /agent -->" },
    });
    open.push(app);
    mkdirSync(join(ws, ".swf", "snippets"), { recursive: true });
    writeFileSync(join(ws, ".swf", "snippets", "zeta.md"), "ZETA");
    const read = () =>
      app.operations.callFromBrowser("prompt_read", { include: ["base", "rendered"] }) as Promise<{ base: string; rendered: string }>;
    const first = await read();
    expect(first.rendered).toBe(`${first.base}\n\nWORKSPACE RULE\n\nEXTRA SNIPPET\n\nZETA\n\n## Project facts (${join(ws, "AGENTS.md")})\n\nUse bd.`);
    expect(first.base).toContain("This factory is mounted");
    expect((await read()).rendered).toBe(first.rendered);
    const lean = (await app.operations.callFromBrowser("prompt_read", {})) as { text: string; base?: string; rendered?: string };
    expect(lean).toEqual({ text: expect.stringContaining("WORKSPACE RULE") });
    expect(lean.base).toBeUndefined();
    expect(lean.rendered).toBeUndefined();
  });

  it("adds the cwd's AGENTS.md when settings.cwd points elsewhere", async () => {
    const project = dir("<!-- agent: must-know -->\nPROJECT FACT\n<!-- /agent -->");
    const { app } = await fauxApp({ cwd: project });
    open.push(app);
    const { rendered } = (await app.operations.callFromBrowser("prompt_read", { include: ["rendered", "base"] })) as { rendered: string };
    expect(rendered).toContain(`## Project facts (${join(project, "AGENTS.md")})\n\nPROJECT FACT`);
  });
});
