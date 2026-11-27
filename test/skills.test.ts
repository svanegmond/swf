import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { parseSkill, SkillsLibrary } from "../server/skills.ts";
import { TestClient } from "./support/wsclient.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});
/** The newest system message's factory section, as the model would see it for this request. */
const lastSystem = (ctx: unknown): string => {
  const messages = (ctx as { messages: { role: string; sections?: Record<string, string> }[] }).messages;
  return [...messages].reverse().find((m) => m.role === "system")?.sections?.factory ?? "";
};
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const skill = (name: string, description: string, body: string) => `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;
const library = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "skills-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "SKILL.md"), text);
  }
  return dir;
};

describe("frontmatter", () => {
  it("reads name and description (plain, quoted, folded) and strips the frontmatter", () => {
    expect(parseSkill("---\nname: a\ndescription: Plain words\nother: x\n---\nBody\n")).toEqual({ name: "a", description: "Plain words", body: "Body" });
    expect(parseSkill('---\nname: "q"\ndescription: \'Quoted: yes\'\n---\nB')).toMatchObject({ name: "q", description: "Quoted: yes" });
    expect(parseSkill("---\nname: f\ndescription: >\n  folded over\n  two lines\nnext: y\n---\nB")).toMatchObject({ description: "folded over two lines" });
    expect(parseSkill("No frontmatter\n")).toEqual({ name: undefined, description: "", body: "No frontmatter" });
  });

  it("lists by directory name with description and a chars/4 token estimate; unsafe or hollow entries are not skills", () => {
    const dir = library({ alpha: skill("alpha", "First", "x".repeat(40)), bare: "no frontmatter, 20 chars" });
    mkdirSync(join(dir, "hollow"));
    const lib = new SkillsLibrary(dir);
    expect(lib.list()).toEqual([
      { name: "alpha", description: "First", tokens: 10 },
      { name: "bare", description: "", tokens: 6 },
    ]);
    expect(() => lib.read("../x")).toThrow(/not installed/);
    expect(() => lib.read("missing")).toThrow(/not installed/);
    expect(new SkillsLibrary(join(dir, "none")).list()).toEqual([]);
  });
});

describe("pinned block", () => {
  it("is sorted by name, ignores input order and duplicates, and skips missing skills", () => {
    const lib = new SkillsLibrary(library({ zed: skill("zed", "z", "ZED BODY"), alpha: skill("alpha", "a", "ALPHA BODY") }));
    const block = lib.pinned(["zed", "gone", "alpha", "zed"]);
    expect(block).toBe(lib.pinned(["alpha", "zed"]));
    expect(block.indexOf("ALPHA BODY")).toBeGreaterThan(-1);
    expect(block.indexOf("ALPHA BODY")).toBeLessThan(block.indexOf("ZED BODY"));
    expect(block).not.toContain("description:");
    expect(lib.pinned([])).toBe("");
    expect(lib.pinned(["gone"])).toBe("");
  });
});

describe("slash expansion", () => {
  const lib = new SkillsLibrary(library({ tdd: skill("tdd", "Test first", "WRITE THE TEST FIRST") }));
  it("replaces /name with the body followed by the rest, and leaves anything else alone", () => {
    expect(lib.expand("/tdd fix the parser")).toBe('<skill name="tdd">\nWRITE THE TEST FIRST\n</skill>\n\nfix the parser');
    expect(lib.expand("/tdd")).toBe('<skill name="tdd">\nWRITE THE TEST FIRST\n</skill>');
    expect(lib.expand("/nope hi")).toBe("/nope hi");
    expect(lib.expand("use /tdd later")).toBe("use /tdd later");
    expect(lib.expand("/tddx hi")).toBe("/tddx hi");
  });
  it("expands the first text part of a resolved input", () => {
    expect(lib.expandInput("/tdd go")).toContain("WRITE THE TEST FIRST");
    const parts = lib.expandInput([{ type: "image", data: "", mimeType: "image/png" }, { type: "text", text: "/tdd go" }]) as { text?: string }[];
    expect(parts[1]!.text).toContain("WRITE THE TEST FIRST");
  });
});

describe("factory", () => {
  it("pins skills into the factory section every turn, stable, and expands a typed /name into the transcript", async () => {
    const files = {
      "skills/alpha/SKILL.md": skill("alpha", "Alpha skill", "ALPHA-BODY-1f"),
      "skills/beta/SKILL.md": skill("beta", "Beta skill", "BETA-BODY-2e"),
    };
    const { app, faux, factory } = await fauxApp({ pinnedSkills: ["beta", "alpha", "ghost"] }, { files });
    open.push(app);
    const seen: string[] = [];
    const say = async (text: string) => {
      faux.setResponses([(ctx) => { seen.push(lastSystem(ctx)); return fauxAssistantMessage("ok"); }]);
      await (await factory.root.submit({ type: "input", content: text }, context)).wait(context);
    };
    await say("one");
    await say("two");
    expect(seen[0]).toContain("ALPHA-BODY-1f");
    expect(seen[0]!.indexOf("ALPHA-BODY-1f")).toBeLessThan(seen[0]!.indexOf("BETA-BODY-2e"));
    expect(seen[1]).toBe(seen[0]);

    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    open.push({ close: async () => client.close() });
    client.watch();
    await client.until(() => client.root !== undefined, 10_000, "root watched");
    faux.setResponses([fauxAssistantMessage("ran")]);
    client.send({ t: "submit", content: "/beta please" });
    await client.until(() => client.idle && faux.state.callCount === 3, 10_000, "answered");
    const typed = JSON.stringify(client.root!.entries.filter((entry) => entry.kind === "pi.user").at(-1));
    expect(typed).toContain("BETA-BODY-2e");
    expect(typed).toContain("please");
    expect(typed).not.toContain("ALPHA-BODY-1f");
  });

  it("skills_list and skills_read answer from the library", async () => {
    const { app, faux, factory } = await fauxApp({}, { files: { "skills/canary/SKILL.md": skill("canary", "Tweets", "CANARY-BODY") } });
    open.push(app);
    faux.setResponses([call("skills_list", {}), call("skills_read", { name: "canary" }), call("skills_read", { name: "missing" }), fauxAssistantMessage("done")]);
    await (await factory.root.submit({ type: "input", content: "check skills" }, context)).wait(context);
    const results = (await factory.root.entries({ order: "ascending" }, 50, undefined, context)).items
      .filter((entry) => entry.kind === "pi.tool-result")
      .map((entry) => entry.model![0] as { isError: boolean; content: { text: string }[] });
    const text = (result: { content: { text: string }[] }) => result.content.map((part) => part.text).join("\n");
    expect(JSON.parse(text(results[0]!))).toEqual([{ name: "canary", description: "Tweets", tokens: 3 }]);
    expect(text(results[1]!)).toContain("CANARY-BODY");
    expect(results[2]!.isError).toBe(true);
  });
});
