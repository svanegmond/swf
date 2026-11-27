import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { copyJson } from "@earendil-works/chord";
import { AgentDoc, defineExtension, hook, ROOT_CONVERSATION_ID, section, ToolTask, type ToolRegistration } from "@earendil-works/pi-durable";
import type { BranchService } from "../branches.ts";
import type { EffectiveSettings } from "../effective-settings.ts";
import type { PromptLayer, UnionSnippet } from "../../shared/protocol.ts";
import { CODE_ROOT } from "../paths.ts";
import { SkillsLibrary } from "../skills.ts";
import { type Snippet, SnippetsService } from "../snippets.ts";
import { fill, shippedPrompt } from "../prompt-text.ts";
import { agentPromptFile, conversationOwner, type TeamAgent } from "../team.ts";

export type PromptParts = { base: string; snippets: { name: string; text: string }[] };

const MARKER = /^<!--\s*section:\s*([A-Za-z0-9_-]+)\s*-->\s*$/;

/** Split SYSTEM_PROMPT.md: text before the first marker is always on; each `<!-- section: name -->` is a snippet. */
export function parsePrompt(text: string): PromptParts {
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
export function readPromptParts(file: string): PromptParts {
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
export function unionSnippets(parts: PromptParts, files: Snippet[]): UnionSnippet[] {
  const inline = parts.snippets.filter((snippet) => !files.some((file) => file.name === snippet.name));
  return [
    ...inline.map((snippet) => ({ name: snippet.name, source: "inline" as const, text: snippet.text })),
    ...files.map((snippet) => ({ name: snippet.name, source: "file" as const, text: snippet.text })),
  ];
}

export function unionSnippetsForFile(promptFile: string, snippets: SnippetsService): UnionSnippet[] {
  return unionSnippets(readPromptParts(promptFile), snippets.list());
}

/** Real path of `path`, resolving symlinks through the nearest existing ancestor. */
function realish(path: string): string {
  let probe = resolve(path);
  const tail: string[] = [];
  while (!existsSync(probe) && dirname(probe) !== probe) {
    tail.unshift(probe.slice(dirname(probe).length + 1));
    probe = dirname(probe);
  }
  return resolve(realpathSync(probe), ...tail);
}

/**
 * Scope: `write` and `edit` may touch the workspace, the conversation's `cwd` (relative paths resolve there, as in the
 * tool env), and the temp directory. `read` may also reach the install (`CODE_ROOT`) so mounted agents can open the
 * orientation map and operation cookbook. `bash` cannot be fenced in process; this guard keeps the honest mistakes
 * (and prompt-injected reads of ~/.ssh) out, it is not a sandbox.
 */
export function pathBlock(
  workspace: string,
  name: string,
  args: Record<string, unknown>,
  cwd: string = workspace,
  codeRoot: string = CODE_ROOT,
): string | undefined {
  if (!["read", "write", "edit"].includes(name)) return undefined;
  const raw = args.path ?? args.file_path;
  if (typeof raw !== "string") return undefined;
  const target = realish(isAbsolute(raw) ? raw : resolve(cwd, raw));
  const roots = [realish(workspace), realish(cwd), realish(tmpdir())];
  if (roots.some((root) => target === root || target.startsWith(root + sep))) return undefined;
  if (name === "read") {
    const code = realish(codeRoot);
    if (target === code || target.startsWith(code + sep)) return undefined;
  }
  return `${raw} is outside this factory's directory (${workspace}${cwd === workspace ? "" : ` or ${cwd}`}). File tools are scoped to the workspace, the working directory, and the temp directory; read may also reach the install.`;
}

const installText = (name: string): string => shippedPrompt(name).trim();

const SELF_MOD_SOURCE = /<!--\s*self-mod-source\s*([\s\S]*?)-->/;

/** Protocol body from `mint.md`'s `<!-- self-mod-source -->` block; empty when absent. */
function selfModProtocol(): string {
  const match = SELF_MOD_SOURCE.exec(installText("mint"));
  return match?.[1]?.trim() ?? "";
}

/** Mode prompt with the private self-mod source block removed so it never reaches the agent. */
function modePrompt(name: "mint" | "mount"): string {
  return installText(name).replace(SELF_MOD_SOURCE, "").trim();
}

/**
 * The swf-owned layer of the system prompt: `server/prompt/base.md` plus the fragment for the workspace's mode. A
 * workspace that is the install itself (a mint, or the checkout) owns its source; any other workspace is a mount. An
 * immutable install (`.swf-immutable` in `codeRoot`) omits the git self-modification protocol for both mint and mount.
 * A pure function of the install and workspace, so it is byte-identical on every request.
 */
export function workspaceBase(workspace: string, codeRoot: string = CODE_ROOT): string {
  const mint = realpathSync(workspace) === realpathSync(codeRoot);
  const immutable = existsSync(join(codeRoot, ".swf-immutable"));
  const map = join(codeRoot, "docs", "repo-orient", "codebase-map.md");
  const protocol = immutable ? "" : selfModProtocol();
  const selfMod = !protocol
    ? ""
    : mint
      ? protocol
      : [
          `The self-modification protocol below acts on the install: run its git, \`npm\`, \`factory_reload\` and \`npm run doctor\` steps with \`${codeRoot}\` as the working directory.`,
          "",
          protocol,
        ].join("\n");
  const text = modePrompt(mint ? "mint" : "mount")
    .replaceAll("{{codeRoot}}", codeRoot)
    .replaceAll(
      "{{map}}",
      existsSync(map)
        ? `Before you plan a platform change, read the orientation map \`${map}\`: it names the lowest tier that works and the recipe to follow.`
        : "This install ships no orientation map.",
    )
    .replaceAll("{{selfMod}}", selfMod);
  return `${installText("base")}\n\n${text}`.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

const MUST_KNOW = /<!--\s*agent:\s*must-know\s*-->([\s\S]*?)<!--\s*\/agent\s*-->/;

/**
 * The project's must-know facts: the `<!-- agent: must-know -->` block of AGENTS.md in the workspace root, then in `cwd`
 * when it is a different directory. A file with no block gets one pointer line, never its whole text.
 */
export function projectFacts(workspace: string, cwd?: string): string {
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
  const pinned = new SkillsLibrary(skillsDir).pinned(pinnedSkills);
  const systemRendered = fill(parts.base, vars);
  return [
    { name: "base", kind: "base", sourcePath: null, overridden: false, editable: false, renderedText: base, rawTemplate: base, templateChars: base.length, renderedChars: base.length },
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
    ...(pinned ? [{ name: "skills", kind: "skills" as const, sourcePath: null, overridden: false, editable: false, renderedText: pinned, rawTemplate: pinned, templateChars: pinned.length, renderedChars: pinned.length }] : []),
    ...(facts ? [{ name: "project", kind: "project" as const, sourcePath: null, overridden: false, editable: false, renderedText: facts, rawTemplate: facts, templateChars: facts.length, renderedChars: facts.length }] : []),
  ];
}

/** Install base, this agent's system prompt, enabled snippets, pinned skills, then project facts. */
export function composePrompt(base: string, effective: EffectiveSettings, promptFile: string, snippets: SnippetsService, workspace: string, agent?: TeamAgent): string {
  return factoryPromptLayers(base, effective, promptFile, snippets, workspace, agent).map((layer) => layer.renderedText).filter(Boolean).join("\n\n");
}

/** The factory extension: always on. Its sections are the install's base and, on a branch, the branch prompt. */
export function createFactoryExtension(effective: EffectiveSettings, promptFile: string, workspace: string, snippets: SnippetsService, tools: ToolRegistration<any>[], branches: BranchService) {
  const base = workspaceBase(workspace);
  return defineExtension({
    name: "factory",
    tools,
    hooks: [hook(ToolTask, { beforeTool: async (call, api, context) => {
      const cwd = (await api.snapshot(AgentDoc, api.conversationId, context))?.cwd ?? workspace;
      const block = pathBlock(workspace, call.name, call.arguments as Record<string, unknown>, cwd);
      if (block) return { block };
      if (!["read", "write", "edit"].includes(call.name)) return undefined;
      const key = typeof call.arguments.path === "string" ? "path" : "file_path";
      const raw = call.arguments[key];
      if (typeof raw !== "string") return undefined;
      // Keep execution on the checked path if cwd changes before the tool builds its environment.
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
          return composePrompt(base, effective, promptFile, snippets, workspace, agent);
        },
        { tag: false },
      ),
      section("branch", async ({ conversationId }, context) => {
        if (conversationId === ROOT_CONVERSATION_ID) return;
        const vars = await branches.promptVars(conversationId, context);
        if (vars !== undefined) return fill(shippedPrompt("branch").trim(), vars);
      }),
    ],
  });
}
