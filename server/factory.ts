import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { InMemoryCredentialStore, type Models } from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  type Conversation,
  type HarnessSettings,
  type Registry,
  type Report,
  type Storage,
} from "@earendil-works/pi-durable";
import type { EnabledProvider } from "../shared/protocol.ts";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { ConfigStore } from "./config.ts";
import { FileCredentialStore, resolveCredentialsPath } from "./credential-store.ts";
import { createFactoryModels, defaultActiveRef, EGRESS_GRANT_REFRESH_MS, requireConfiguredProviders, scheduleCatalogRefresh, scheduleEgressGrantRefresh } from "./models.ts";
import { CODE_ROOT, type Paths } from "./paths.ts";
import type { OpenRouterCatalog } from "./openrouter-catalog.ts";
import { parseProjectEnvAllow } from "./project-env-allow.ts";
import { ProjectExecutionEnv } from "./project-env.ts";
import { Rooms } from "./rooms.ts";
import { mcpHeaderEnvNames } from "./remote-mcp.ts";
import { EffectiveSettings } from "./effective-settings.ts";
import { SettingsWatcher } from "./settings-watcher.ts";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { createHarnessTelemetry } from "./telemetry.ts";
import { compactionSettings, createCompactionOverrideState, type CompactionOverrideState } from "./compaction-fit.ts";
import { RecentReports } from "./recent-reports.ts";
import { readRevision } from "./revision.ts";

export const context = BACKGROUND_CONTEXT;

export type FactoryOptions = {
  paths: Paths;
  /** Default: SQLite at paths.dbFile. */
  storage?: Storage;
  /** Default: every provider configured from the environment. */
  models?: Models;
};

export type Factory = {
  paths: Paths;
  harness: Harness;
  root: Conversation;
  store: ConfigStore;
  effective: EffectiveSettings;
  registry: Registry;
  settings: SettingsWatcher;
  rooms: Rooms;
  telemetry: TelemetryContext;
  models: Models;
  /** The OpenRouter model catalog, when OpenRouter is configured. */
  catalog: OpenRouterCatalog | undefined;
  providers: readonly EnabledProvider[];
  /** Host-only extra names for project shells; from `SWF_PROJECT_ENV_ALLOW` at boot. */
  projectEnvAllow: readonly string[];
  bootedAt: number;
  /** Source revision at boot (`REVISION` file or git HEAD), or null when neither is available. */
  revision: string | null;
  /** Bounded ring of recent `onReport` faults for `factory_status`. */
  recentReports: RecentReports;
  /** Extra boot-time services (cron, pages watcher) register their stop functions here. */
  onClose: (() => void | Promise<void>)[];
  /** Called for every pi-durable report (faulted tasks, crash loops, storage failures). */
  reportListeners: ((report: Report) => void)[];
  /** Rebuild compaction `modelOverrides` from the model catalog and current settings base. */
  rebuildCompactionOverrides: () => void;
  /** Compaction settings the harness reads (base + host-built `modelOverrides`). */
  harnessCompaction: CompactionOverrideState["settings"];
  close(): Promise<void>;
};

/**
 * Boot the factory: open the harness over SQLite, build the registry, apply settings to the root agent, then
 * resume() so an interrupted run continues with the configured model. `install` adds every extension, because the
 * factory's and team's operations need the opened harness.
 */
export async function openFactory(
  options: FactoryOptions,
  install: (factory: Factory) => void | Promise<void> = () => {},
): Promise<Factory> {
  const { paths } = options;
  const projectEnvAllow = parseProjectEnvAllow(process.env);
  mkdirSync(paths.pagesDir, { recursive: true });
  const store = new ConfigStore(paths.swfDir);

  let providers: EnabledProvider[] = [];
  let catalogCell: { current: OpenRouterCatalog | undefined } = { current: undefined };
  let syncEgressGrants: (() => Promise<void>) | undefined;
  let models = options.models;
  if (!models) {
    const credentialsFile = resolveCredentialsPath(process.env, paths.workspace);
    const credentials = credentialsFile ? new FileCredentialStore(credentialsFile) : new InMemoryCredentialStore();
    const created = await createFactoryModels(process.env, credentials, fetch, paths.modelCatalogFile);
    models = created.models;
    catalogCell = created.catalogCell;
    syncEgressGrants = created.syncEgressGrants;
    providers = created.enabled;
    requireConfiguredProviders(providers);
  }
  store.start(defaultActiveRef(providers));

  mkdirSync(dirname(paths.dbFile), { recursive: true });
  const storage = options.storage ?? (await openNodeSqliteStorage(paths.dbFile));
  const registry = createRegistry();
  const effective = new EffectiveSettings(store, providers);
  const rooms = new Rooms(effective);
  const compactionOverrides = createCompactionOverrideState();

  const rebuildCompactionOverrides = () => {
    compactionOverrides.rebuild(models.getModels(), effective.settings.compaction);
  };
  rebuildCompactionOverrides();
  const harnessCompaction: CompactionOverrideState["settings"] = (base) =>
    compactionSettings(compactionOverrides, base, rebuildCompactionOverrides);

  // Run policy is read at every use; these getters see the settings the watcher last applied.
  const settings: HarnessSettings = {
    get compaction() {
      return harnessCompaction(effective.settings.compaction);
    },
    get afterFailedRun() {
      return effective.settings.afterFailedRun;
    },
    get followUpMode() {
      return effective.settings.followUpMode ?? "all";
    },
  };

  const telemetry = createHarnessTelemetry();
  const reportListeners: ((report: Report) => void)[] = [];
  const recentReports = new RecentReports();
  const revision = readRevision(CODE_ROOT);
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      settings,
      telemetry,
      env: ({ cwd }) =>
        new ProjectExecutionEnv({
          cwd: cwd ?? paths.workspace,
          strip: () => mcpHeaderEnvNames(effective.settings),
          passThrough: () => projectEnvAllow,
        }),
      onReport: (report: Report) => {
        console.error(`[durable] ${report.kind}: ${(report.error as Error | undefined)?.message ?? ""}`);
        recentReports.push(report);
        for (const listener of reportListeners) {
          try {
            listener(report);
          } catch {
            // a listener must not break reporting
          }
        }
      },
    },
    context,
  );
  const root = await harness.root(context);
  rooms.bindAbortSubmission((id, ctx, conv) => harness.abortSubmission(id, ctx, conv));
  const watcher = new SettingsWatcher(effective, root, harness, registry, rooms, context);

  const factory: Factory = {
    paths,
    harness,
    root,
    store,
    effective,
    registry,
    settings: watcher,
    rooms,
    telemetry,
    models,
    get catalog() {
      return catalogCell.current;
    },
    providers,
    projectEnvAllow,
    bootedAt: Date.now(),
    revision,
    recentReports,
    onClose: [
      ...(catalogCell.current || syncEgressGrants
        ? [scheduleCatalogRefresh(models, { onRefreshed: rebuildCompactionOverrides })]
        : []),
      ...(syncEgressGrants ? [scheduleEgressGrantRefresh(syncEgressGrants, EGRESS_GRANT_REFRESH_MS, rebuildCompactionOverrides)] : []),
    ],
    reportListeners,
    rebuildCompactionOverrides,
    harnessCompaction,
    async close() {
      for (const stop of factory.onClose.splice(0).reverse()) await stop();
      store.stop();
      await harness.close(context);
    },
  };
  await install(factory);
  await watcher.start();
  await harness.resume();
  return factory;
}
