import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UserInput } from "@earendil-works/pi-durable";

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const SLASH = /^\/([a-z0-9][a-z0-9_-]{0,63})(?:\s+([\s\S]*))?$/;

type SkillSummary = { name: string; description: string; tokens: number };
type ParsedSkill = { name: string | undefined; description: string; body: string };

/** The rough size of a skill in model tokens: characters over four. */
const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

function scalar(raw: string): string {
  const value = raw.trim();
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.length > 1 && value.endsWith(quote)) return value.slice(1, -1);
  return value;
}

/** Frontmatter `key: value` lines for `keys` only: plain, quoted, or a `>` / `|` block scalar. Nothing else of YAML is read. */
function frontmatterFields(block: string, keys: string[]): Record<string, string> {
  const fields: Record<string, string> = {};
  const lines = block.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = /^([A-Za-z_-]+):[ \t]*(.*)$/.exec(lines[i]!);
    if (!match || !keys.includes(match[1]!)) continue;
    const [, key, rest] = match;
    if (/^[>|][+-]?$/.test(rest!)) {
      const folded = rest!.startsWith(">");
      const body: string[] = [];
      while (i + 1 < lines.length && (lines[i + 1]!.trim() === "" || /^\s/.test(lines[i + 1]!))) body.push(lines[++i]!.trim());
      fields[key!] = (folded ? body.join(" ") : body.join("\n")).trim();
    } else fields[key!] = scalar(rest!);
  }
  return fields;
}

/** Split a SKILL.md into its name, description and body (frontmatter removed). */
function parseSkill(text: string): ParsedSkill {
  const match = FRONTMATTER.exec(text);
  if (!match) return { name: undefined, description: "", body: text.trim() };
  const fields = frontmatterFields(match[1]!, ["name", "description"]);
  return { name: fields.name || undefined, description: fields.description ?? "", body: text.slice(match[0].length).trim() };
}

/** The catalog's one sentence: what the two tools do. Policy's words. */
const CATALOG_SENTENCE = "`swf call skills_list` shows when to use each skill; `swf call skills_read name=<skill>` loads one.";

/**
 * The skills library: `<dir>/<name>/SKILL.md`, read in place. The one implementation behind the `skills_*` operations,
 * the pinned block of the system prompt, and `/name` invocation in the composer.
 */
export class SkillsLibrary {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir;
  }

  #file(name: string): string {
    if (!NAME.test(name)) throw new Error(`skill "${name}" is not installed`);
    return join(this.dir, name, "SKILL.md");
  }

  names(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true })
      .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && NAME.test(entry.name) && existsSync(this.#file(entry.name)))
      .map((entry) => entry.name)
      .sort();
  }

  /** The whole SKILL.md, frontmatter included. */
  read(name: string): string {
    const file = this.#file(name);
    if (!existsSync(file)) throw new Error(`skill "${name}" is not installed`);
    return readFileSync(file, "utf8");
  }

  /** Every skill by directory name, with the frontmatter's description and the size of its body. */
  list(): SkillSummary[] {
    return this.names().map((name) => {
      const parsed = parseSkill(this.read(name));
      return { name, description: parsed.description, tokens: estimateTokens(parsed.body) };
    });
  }

  /**
   * The names-only catalog every seat's prompt carries: one sentence, then the names. Empty when the library
   * has no skill. A pure function of the directory listing, so the prefix stays byte-identical between requests.
   */
  catalog(): string {
    const names = this.names();
    return names.length === 0 ? "" : `## Skills library\n\n${CATALOG_SENTENCE}\n\n${names.join(", ")}`;
  }

  /**
   * The system-prompt block for these pinned skills: bodies in name order, a pure function of the files, so the prefix
   * stays byte-identical between requests. A name with no installed skill is skipped. Empty when nothing is pinned.
   */
  pinned(names: readonly string[]): string {
    const blocks: string[] = [];
    for (const name of [...new Set(names)].sort()) {
      if (!NAME.test(name) || !existsSync(this.#file(name))) continue;
      blocks.push(`<skill name="${name}">\n${parseSkill(this.read(name)).body}\n</skill>`);
    }
    return blocks.length === 0 ? "" : `## Pinned skills\n\n${blocks.join("\n\n")}`;
  }

  /** `/name rest` becomes the skill's body in a `<skill>` tag (the transcript folds it) followed by `rest`. Any other text, or a name with no skill, is returned as it is. */
  expand(text: string): string {
    const match = SLASH.exec(text.trim());
    if (!match || !existsSync(this.#file(match[1]!))) return text;
    const body = `<skill name="${match[1]}">\n${parseSkill(this.read(match[1]!)).body}\n</skill>`;
    const rest = match[2]?.trim();
    return rest ? `${body}\n\n${rest}` : body;
  }

  /** `expand` for the first text of a resolved submit. */
  expandInput(input: UserInput): UserInput {
    if (typeof input === "string") return this.expand(input);
    if (!Array.isArray(input)) return input;
    const first = input.findIndex((part) => part.type === "text");
    if (first < 0) return input;
    return input.map((part, index) => (index === first && part.type === "text" ? { ...part, text: this.expand(part.text) } : part));
  }
}

let cachedDir = "";
let cachedLibrary: SkillsLibrary | undefined;

export function getSkillsLibrary(dir: string): SkillsLibrary {
  if (!cachedLibrary || cachedDir !== dir) {
    cachedDir = dir;
    cachedLibrary = new SkillsLibrary(dir);
  }
  return cachedLibrary;
}
