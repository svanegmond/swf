import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function shippedPrompt(name: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`invalid prompt name "${name}"`);
  return readFileSync(new URL(`./prompt/${name}.md`, import.meta.url), "utf8");
}

export function promptText(name: string, swfDir: string): string {
  const file = promptPath(name, swfDir);
  return readFileSync(file, "utf8");
}

/** The file a layer is read from: `.swf/prompts/<name>.md` when the factory overrides it, else the shipped one. */
export function promptPath(name: string, swfDir: string): string {
  shippedPrompt(name);
  const file = join(swfDir, "prompts", `${name}.md`);
  return existsSync(file) ? file : fileURLToPath(new URL(`./prompt/${name}.md`, import.meta.url));
}

/** The handle of the review seat; a member by this handle starts with the review charter as its SYSTEM_PROMPT.md. */
export const REVIEW_SEAT = "review";

export function fill(text: string, vars: Readonly<Record<string, string>>): string {
  return text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (match, key: string) => Object.hasOwn(vars, key) ? vars[key]! : match);
}
