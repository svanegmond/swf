import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function shippedPrompt(name: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`invalid prompt name "${name}"`);
  return readFileSync(new URL(`./prompt/${name}.md`, import.meta.url), "utf8");
}

export function promptText(name: string, swfDir: string): string {
  const shipped = shippedPrompt(name);
  const file = join(swfDir, "prompts", `${name}.md`);
  return existsSync(file) ? readFileSync(file, "utf8") : shipped;
}

export function fill(text: string, vars: Readonly<Record<string, string>>): string {
  return text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (match, key: string) => Object.hasOwn(vars, key) ? vars[key]! : match);
}
