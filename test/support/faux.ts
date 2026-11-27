import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { type App, startApp } from "../../server/app.ts";
import { DEFAULT_SETTINGS } from "../../server/config.ts";
import { atomicWriteJson } from "../../server/fsutil.ts";
import { makePaths } from "../../server/paths.ts";

/**
 * The whole app over MemoryStorage with a scripted faux provider for deterministic unit, integration, and browser drills.
 *
 * The faux provider exists to test orchestration: turns, queues, tools, and steering.
 * It deliberately does not serialize a provider request, run pi-ai's message transformation
 * (such as replacing images for text-only models), or ever refuse a request.
 * Request-level checks belong in test/provider-contract.test.ts.
 */
export async function fauxApp(settings: Record<string, unknown> = {}, options: { dir?: string; port?: number; host?: string; sqlite?: boolean; cronHeartbeatMs?: number; exit?: (code: number) => void; harnessFiles?: Record<string, string>; files?: Record<string, string>; responses?: FauxResponseStep[] } = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "swf-test-"));
  const paths = makePaths(dir);
  for (const [file, text] of Object.entries(options.files ?? {})) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  for (const [file, text] of Object.entries(options.harnessFiles ?? {})) {
    mkdirSync(paths.harnessDir, { recursive: true });
    writeFileSync(join(paths.harnessDir, file), text);
  }
  if (!existsSync(paths.promptFile)) writeFileSync(paths.promptFile, "You are a test factory.\n\n<!-- section: extra -->\nEXTRA SNIPPET\n");
  const faux = fauxProvider({ models: [{ id: "faux-1" }, { id: "faux-2" }] });
  if (options.responses) faux.setResponses(options.responses);
  const models = createModels();
  models.setProvider(faux.provider);
  if (!existsSync(join(paths.swfDir, "settings.json"))) {
    atomicWriteJson(join(paths.swfDir, "settings.json"), {
      ...DEFAULT_SETTINGS,
      skillsDir: join(dir, "skills"),
      models: {
        active: { ref: "faux/faux-1", reasoningEffort: "none" },
        presets: [
          { slug: "light", config: { ref: "faux/faux-2", reasoningEffort: "none" } },
          { slug: "deep", config: { ref: "faux/faux-1", reasoningEffort: "high" } },
        ],
        subagent: "light",
      },
      ...settings,
    });
  }
  const storage = options.sqlite ? await openNodeSqliteStorage(paths.dbFile) : new MemoryStorage();
  const app: App = await startApp({ paths, port: options.port ?? 0, host: options.host, storage, models, cronHeartbeatMs: options.cronHeartbeatMs, exit: options.exit });
  return { app, faux, paths, dir, factory: app.factory };
}
