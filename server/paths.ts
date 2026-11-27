import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Where the factory's own code lives (this repo). */
export const CODE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export type Paths = {
  /** The workspace the agent works in; defaults to CODE_ROOT. */
  workspace: string;
  swfDir: string;
  pagesDir: string;
  promptFile: string;
  snippetsDir: string;
  harnessDir: string;
  dbFile: string;
  reloadSentinel: string;
  buildErrorLog: string;
  /** Disk cache of OpenRouter's GET /models body. */
  modelCatalogFile: string;
  clientDist: string;
};

/**
 * All locations derive from the workspace: `.swf/`, `pages/`, SYSTEM_PROMPT.md and the SQLite file.
 * The DB is `.swf/factory.sqlite` unless `SWF_DB` overrides it.
 */
export function makePaths(workspace: string = process.env.SWF_ROOT ?? CODE_ROOT): Paths {
  const root = resolve(workspace);
  const swfDir = join(root, ".swf");
  const dbFile = resolve(process.env.SWF_DB ?? join(swfDir, "factory.sqlite"));
  return {
    workspace: root,
    swfDir,
    pagesDir: join(root, "pages"),
    promptFile: join(root, "SYSTEM_PROMPT.md"),
    snippetsDir: join(swfDir, "snippets"),
    harnessDir: join(root, "harness_engineering"),
    dbFile,
    reloadSentinel: join(swfDir, "reload.json"),
    buildErrorLog: join(swfDir, "build-error.log"),
    modelCatalogFile: join(swfDir, "state", "openrouter-catalog.json"),
    clientDist: join(CODE_ROOT, "client", "dist"),
  };
}

/** `.swf/instance.json` is written by `npm run mint`: a minted factory's own port, parent commit and mint time. */
export function readInstance(paths: Paths): { port?: number; parent?: string; mintedAt?: string; name?: string; allowedHosts?: string[] } {
  try {
    return JSON.parse(readFileSync(join(paths.swfDir, "instance.json"), "utf8"));
  } catch {
    return {};
  }
}

export const PORT = Number(process.env.PORT ?? 4900);
