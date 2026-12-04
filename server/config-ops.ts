import { readFileSync, rmSync } from "node:fs";
import { str } from "@earendil-works/pi-schema";
import { type ConfigStore, type Domain } from "./config.ts";
import { configDescribe } from "./config-describe.ts";
import { atomicWrite } from "./fsutil.ts";
import type { SettingsWatcher } from "./settings-watcher.ts";

export type ConfigDeps = { store: ConfigStore; settings: SettingsWatcher };

export const CONFIG_KEY = str({ description: "Dotted path (settings, ui), job name (cron), theme name (themes), or prefix filter (config_describe)" });

function readOptionalText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * What the `config_*` operations run: validate, write atomically, and (for
 * settings) wait until the settings watcher has applied it, so the very next model request already sees it. Cron whole-job
 * creates stamp `anchor` inside ConfigStore.apply (shared with cron_set).
 */
export async function applyConfig(
  deps: ConfigDeps,
  domain: Domain,
  op: "get" | "set" | "delete" | "describe",
  key?: string,
  value?: unknown,
) {
  if (op === "describe") return { ok: true as const, value: configDescribe(domain, key, deps.store.extensionSettingsSchemas()) };
  const settingsFile = domain === "settings" && op !== "get" ? deps.store.file("settings") : undefined;
  const priorSettings = settingsFile !== undefined ? readOptionalText(settingsFile) : undefined;
  const result = deps.store.apply(domain, op, key, value);
  if (settingsFile !== undefined) {
    await deps.settings.apply();
    if (deps.settings.lastError) {
      const err = deps.settings.lastError;
      if (priorSettings !== undefined) atomicWrite(settingsFile, priorSettings);
      else rmSync(settingsFile, { force: true });
      await deps.settings.apply();
      throw new Error(`rejected: ${err}`);
    }
  }
  return result;
}
