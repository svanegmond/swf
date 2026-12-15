import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { copyJson } from "@earendil-works/chord/json";
import { AgentDoc, defineExtension, hook, section, ToolTask, type ToolRegistration } from "@earendil-works/pi-durable";
import type { BranchService } from "../branches.ts";
import type { EffectiveSettings } from "../effective-settings.ts";
import type { Settings } from "../config-schema.ts";
import type { PromptLayer, UnionSnippet } from "../../shared/protocol.ts";
import { getSkillsLibrary } from "../skills.ts";
import { type Snippet, SnippetsService } from "../snippets.ts";
import { fill, promptPath, promptText, REVIEW_SEAT, shippedPrompt } from "../prompt-text.ts";
import { agentPromptFile, conversationOwner, type TeamAgent } from "../team.ts";

type PromptParts = { base: string; snippets: { name: string; text: string }[] };

const MARKER = /^<!--\s*section:\s*([A-Za-z0-9_-]+)\s*-->\s*$/;

/** Split SYSTEM_PROMPT.md: text before the first marker is always on; each `<!-- section: name -->` is a snippet. */
function parsePrompt(text: string): PromptParts {
  const parts: PromptParts = { base: "", snippets: [] };
  let current: { name: string; lines: string[] } | undefined;
  const baseLines: string[] = [];
  for (const line of text.split("\n")) {
    const match = MARKER.exec(line);
    if (match) {
      if (current) parts.snippets.push({ name: current.name, text: current.lines.join("\n").trim() });
      current = { name: match[1]!, lines: [] };
    } else if (current) current.lines.push(line);
    else baseLines.push(line);
  }
  if (current) parts.snippets.push({ name: current.name, text: current.lines.join("\n").trim() });
  parts.base = baseLines.join("\n").trim();
  return parts;
}

const caches = new Map<string, { mtimeMs: number; size: number; parts: PromptParts }>();
function readPromptParts(file: string): PromptParts {
  try {
    const stat = statSync(file);
    const cache = caches.get(file);
    if (cache?.mtimeMs === stat.mtimeMs && cache.size === stat.size) return cache.parts;
    const parts = parsePrompt(readFileSync(file, "utf8"));
    caches.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, parts });
    return parts;
  } catch {
    return { base: "", snippets: [] };
  }
}

/** Inline sections in SYSTEM_PROMPT.md plus file snippets — the union `composePrompt` uses. */
function unionSnippets(parts: PromptParts, files: Snippet[]): UnionSnippet[] {
  const inline = parts.snippets.filter((snippet) => !files.some((file) => file.name === snippet.name));
  return [
    ...inline.map((snippet) => ({ name: snippet.name, source: "inline" as const, text: snippet.text })),
    ...files.map((snippet) => ({ name: snippet.name, source: "file" as const, text: snippet.text })),
  ];
}

export function unionSnippetsForFile(promptFile: string, snippets: SnippetsService): UnionSnippet[] {
  return unionSnippets(readPromptParts(promptFile), snippets.list());
}

const installText = (name: string): string => shippedPrompt(name).trim();

const SELF_MOD_SOURCE = /<!--\s*self-mod-source\s*([\s\S]*?)-->/;

/** Protocol body from `mint.md`'s `<!-- self-mod-source -->` block; empty when absent. */
function selfModProtocol(): string {
  const match = SELF_MOD_SOURCE.exec(installText("mint"));
  return match?.[1]?.trim() ?? "";
}

/** Whether the workspace is a copy of swf's own source, the only place mint.md's claims about it are true. */
const holdsSwfSource = (workspace: string): boolean => existsSync(join(workspace, "server", "prompt"));

/**
 * The swf-owned layer of the system prompt: `server/prompt/base.md`, plus `mint.md` (the workspace is its own copy of swf) when
 * the workspace holds swf source. A pure function of the workspace's kind and whether the factory has a team, so it is
 * byte-identical on every request. A team's seats get no self-modification protocol: their charters give the source workflow.
 */
export function workspaceBase(workspace: string, team = false): string {
  if (!holdsSwfSource(workspace)) return `${installText("base").trimEnd()}\n`;
  const protocol = team ? "" : selfModProtocol();
  const text = installText("mint").replace(SELF_MOD_SOURCE, "").replaceAll("{{selfMod}}", protocol).trim();
  return `${installText("base")}\n\n${text}`.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

const MUST_KNOW = /<!--\s*agent:\s*must-know\s*-->([\s\S]*?)<!--\s*\/agent\s*-->/;

/**
 * The project's must-know facts: the `<!-- agent: must-know -->` block of AGENTS.md in the workspace root, then in `cwd`
 * when it is a different directory. A file with no block gets one pointer line, never its whole text.
 */
function projectFacts(workspace: string, cwd?: string): string {
  const seen: string[] = [];
  const facts: string[] = [];
  for (const dir of [workspace, cwd]) {
    if (dir === undefined || !existsSync(join(dir, "AGENTS.md"))) continue;
    const real = realpathSync(dir);
    if (seen.includes(real)) continue;
    seen.push(real);
    const file = join(dir, "AGENTS.md");
    const body = MUST_KNOW.exec(readFileSync(file, "utf8"))?.[1]?.trim();
    facts.push(body ? `## Project facts (${file})\n\n${body}` : `A project instruction file is at ${file}; read it before working on the project.`);
  }
  return facts.join("\n\n");
}

export function factoryPromptLayers(base: string, effective: EffectiveSettings, promptFile: string, snippets: SnippetsService, workspace: string, agent?: TeamAgent): PromptLayer[] {
  const { toggles, cwd } = effective.prompt();
  const file = agentPromptFile(agent, effective.store, promptFile);
  const raw = existsSync(file) ? readFileSync(file, "utf8") : "";
  const parts = readPromptParts(file);
  const vars = agent === undefined ? {} : effective.agentVars(agent);
  const merged = unionSnippets(parts, snippets.list());
  const facts = projectFacts(workspace, cwd);
  const { skillsDir, pinnedSkills } = effective.settings;
  const library = getSkillsLibrary(skillsDir);
  const catalog = library.catalog();
  const pinned = library.pinned(pinnedSkills);
  const systemRendered = fill(parts.base, vars);
  // A team member (not Lead) reads `member.md` between the base and its own charter.
  const memberRaw = agent === undefined || agent.handle === "lead" ? undefined : promptText("member", effective.store.dir);
  const memberText = memberRaw === undefined ? "" : fill(memberRaw.trim(), vars);
  return [
    { name: "base", kind: "base", sourcePath: null, overridden: false, editable: false, renderedText: base, rawTemplate: base, templateChars: base.length, renderedChars: base.length },
    ...(memberRaw === undefined ? [] : [{ name: "member", kind: "conversation" as const, sourcePath: promptPath("member", effective.store.dir), overridden: existsSync(join(effective.store.dir, "prompts", "member.md")), editable: true, renderedText: memberText, rawTemplate: memberRaw, templateChars: memberRaw.length, renderedChars: memberText.length }]),
    { name: "system", kind: "agent", sourcePath: file, overridden: existsSync(file), editable: true, renderedText: systemRendered, rawTemplate: raw, templateChars: raw.length, renderedChars: systemRendered.length },
    ...merged.filter((snippet) => toggles[snippet.name] !== false).map((snippet): PromptLayer => {
      const text = fill(snippet.text, vars);
      return {
        name: `snippet:${snippet.name}`,
        kind: "snippet",
        sourcePath: snippet.source === "file" ? join(effective.store.dir, "snippets", `${snippet.name}.md`) : file,
        overridden: false,
        editable: false,
        renderedText: text,
        rawTemplate: snippet.text,
        templateChars: snippet.text.length,
        renderedChars: text.length,
      };
    }),
    ...(catalog ? [{ name: "skills-catalog", kind: "skills" as const, sourcePath: null, overridden: false, editable: false, renderedText: catalog, rawTemplate: catalog, templateChars: catalog.length, renderedChars: catalog.length }] : []),
    ...(pinned ? [{ name: "skills", kind: "skills" as const, sourcePath: null, overridden: false, editable: false, renderedText: pinned, rawTemplate: pinned, templateChars: pinned.length, renderedChars: pinned.length }] : []),
    ...(facts ? [{ name: "project", kind: "project" as const, sourcePath: null, overridden: false, editable: false, renderedText: facts, rawTemplate: facts, templateChars: facts.length, renderedChars: facts.length }] : []),
  ];
}

/** Install base, a member's `member.md`, this agent's system prompt, enabled snippets, pinned skills, then project facts. */
function composePrompt(base: string, effective: EffectiveSettings, promptFile: string, snippets: SnippetsService, workspace: string, agent?: TeamAgent): string {
  return factoryPromptLayers(base, effective, promptFile, snippets, workspace, agent).map((layer) => layer.renderedText).filter(Boolean).join("\n\n");
}

/** Whether the roster has a member besides Lead: a team, whose seats follow their charters. */
export const hasTeam = (settings: Settings): boolean => Object.keys(settings.team.members).length > 0;

/** The factory extension: always on. Its sections are the install's base, on a branch the branch prompt, and for Lead with no review seat the review task. */
export function createFactoryExtension(effective: EffectiveSettings, promptFile: string, workspace: string, snippets: SnippetsService, tools: ToolRegistration<any>[], branches: BranchService) {
  const bases = { alone: workspaceBase(workspace), team: workspaceBase(workspace, true) };
  return defineExtension({
    name: "factory",
    tools,
    hooks: [hook(ToolTask, { beforeTool: async (call, api, context) => {
      if (!["read", "write", "edit"].includes(call.name)) return undefined;
      const cwd = (await api.snapshot(AgentDoc, api.conversationId, context))?.cwd ?? workspace;
      const key = typeof call.arguments.path === "string" ? "path" : "file_path";
      const raw = call.arguments[key];
      if (typeof raw !== "string") return undefined;
      // Resolve against the cwd now, so the call keeps its path if cwd changes before the tool builds its environment.
      const args = copyJson(call.arguments);
      if (args === null || typeof args !== "object" || Array.isArray(args)) throw new Error("tool arguments must be an object");
      args[key] = resolve(cwd, raw);
      return { arguments: args };
    } })],
    sections: [
      section(
        "factory",
        async (input, context) => {
          const agent = (await conversationOwner(input.conversationId, input.read, effective.settings, context))?.agent;
          return composePrompt(hasTeam(effective.settings) ? bases.team : bases.alone, effective, promptFile, snippets, workspace, agent);
        },
        { tag: false },
      ),
      // Lead only, while no member is the review seat (an empty roster included): how to get a PR reviewed.
      section("review-task", async ({ conversationId, read }, context) => {
        if (effective.settings.team.members[REVIEW_SEAT] !== undefined) return undefined;
        const owner = await conversationOwner(conversationId, read, effective.settings, context);
        if (owner?.agent.handle !== "lead" || owner.isBranch) return undefined;
        return fill(promptText("review-task", effective.store.dir).trim(), { charter: promptPath("review", effective.store.dir) });
      }),
      section("branch", async ({ conversationId }, context) => {
        const vars = await branches.promptVars(conversationId, context);
        if (vars !== undefined) return fill(shippedPrompt("branch").trim(), vars);
      }),
    ],
  });
}
