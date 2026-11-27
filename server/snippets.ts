import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "./fsutil.ts";

export type Snippet = { name: string; text: string };

const NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/** Prompt snippets as files: .swf/snippets/<name>.md. The one implementation behind the `snippets_*` operations. */
export class SnippetsService {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  #file(name: string): string {
    if (!NAME.test(name)) throw new Error(`snippet name "${name}" must be lower-case letters, digits, - or _ (up to 48)`);
    return join(this.dir, `${name}.md`);
  }

  list(): Snippet[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((file) => file.endsWith(".md") && NAME.test(file.slice(0, -3)))
      .sort()
      .map((file) => ({ name: file.slice(0, -3), text: readFileSync(join(this.dir, file), "utf8").trim() }));
  }

  get(name: string): Snippet {
    const file = this.#file(name);
    if (!existsSync(file)) throw new Error(`no snippet "${name}"`);
    return { name, text: readFileSync(file, "utf8").trim() };
  }

  set(name: string, text: string): Snippet {
    if (text.trim() === "") throw new Error("snippet text is empty");
    mkdirSync(this.dir, { recursive: true });
    atomicWrite(this.#file(name), `${text.trim()}\n`);
    return { name, text: text.trim() };
  }

  delete(name: string): { name: string } {
    const file = this.#file(name);
    if (!existsSync(file)) throw new Error(`no snippet "${name}"`);
    rmSync(file);
    return { name };
  }
}
