import type { Server } from "node:http";
import type { Models } from "@earendil-works/pi-ai";
import type { Storage } from "@earendil-works/pi-durable";
import { createPagesExtension } from "./extensions/pages.ts";
import { createSubagentExtension } from "./extensions/subagent.ts";
import { factoryControlOperations } from "./extensions/factory-control.ts";
import { createFactoryExtension } from "./extensions/factory.ts";
import { createTeamExtension } from "./extensions/team.ts";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { ContextService } from "./context.ts";
import { CronService, createCronExtension, cronOperations } from "./extensions/cron.ts";
import { markReloadDone } from "./extensions/reload.ts";
import { SnippetsService } from "./snippets.ts";
import { TasksService } from "./tasks.ts";
import { loadHarnessDir, type HarnessLoad, type HarnessTarget } from "./harness-dir.ts";
import { HostRegistry } from "./host.ts";
import { Operations } from "./operations.ts";
import type { EffectiveSettings } from "./effective-settings.ts";
import { registerCoreMetrics } from "./metrics-core.ts";
import { registerTelemetryMetrics } from "./telemetry-metrics.ts";
import { policyFromEnv } from "./security.ts";
import { context as bgContext, type Factory, openFactory } from "./factory.ts";
import { createHttpServer } from "./http.ts";
import { type Paths, readInstance } from "./paths.ts";
import { PagesService } from "./pages.ts";
import { WorkspaceService } from "./workspace.ts";
import { conversationNavOperations } from "./conversation-nav-rpc.ts";
import { BranchService } from "./branches.ts";
import { coreOperations } from "./rpc.ts";
import { settingsOperations } from "./rpc-config.ts";
import { workspaceOperations } from "./rpc-workspace.ts";
import { PromptsService } from "./prompts.ts";
import { promptsOperations } from "./rpc-prompts.ts";
import { teamOperations } from "./rpc-team.ts";
import { AGENT_SURFACE_TOPIC, BRANCHES_TOPIC, FOCUS_TOPIC, type AgentSurfacePush, type FocusPushSelection } from "../shared/protocol.ts";
import { mcpHeaderEnvNames } from "./remote-mcp.ts";
import { TerminalTable } from "./terminal.ts";
import { hostFiles } from "./host-files.ts";
import { namedCredentials } from "./credential-store.ts";
import { InputCaptures } from "./input-captures.ts";
import { WsBridge } from "./ws.ts";

export type App = {
  factory: Factory;
  cron: CronService;
  pages: PagesService;
  operations: Operations;
  bridge: WsBridge;
  server: Server;
  port: number;
  close(): Promise<void>;
};

export type AppOptions = { exit?: (code: number) => void; paths: Paths; port: number; host?: string; storage?: Storage; models?: Models; cronHeartbeatMs?: number };

/** Everything the process runs: harness + extensions + HTTP/WS. Tests and server/index.ts both start it here. */
export async function startApp(options: AppOptions): Promise<App> {
  const { paths } = options;
  const pages = new PagesService(paths.pagesDir);
  const workspace = new WorkspaceService(paths.workspace);
  const snippets = new SnippetsService(paths.snippetsDir);
  let effective!: EffectiveSettings;
  const operations = new Operations((name) => effective.extensionOn(name));
  const host = new HostRegistry();
  const policy = policyFromEnv(readInstance(paths));
  let bridge!: WsBridge;
  let captures!: InputCaptures;
  let branches!: BranchService;

  let cronService!: CronService;
  let tasks!: TasksService;
  let harnessDir: HarnessLoad = { loaded: [], errors: [] };
  const factory = await openFactory({ paths, storage: options.storage, models: options.models }, async (f) => {
    effective = f.effective;
    captures = new InputCaptures((key, value) => void f.store.apply("settings", "set", key, value));
    tasks = new TasksService(f);
    branches = new BranchService(f.harness, f.effective, workspace, captures);
    const prompts = new PromptsService(f, snippets);
    const factoryRows = operations.add("factory", [
      ...factoryControlOperations({
        tasks,
        snippets,
        store: f.store,
        settings: f.settings,
        context: new ContextService(f),
        operations,
        factory: f,
        exit: options.exit ?? ((code) => process.exit(code)),
        pushSurface: (data: AgentSurfacePush) => bridge.push(AGENT_SURFACE_TOPIC, data),
        pushFocus: (selection: FocusPushSelection) => bridge.push(FOCUS_TOPIC, selection),
        pages,
        prompts,
      }),
      ...coreOperations(f),
      ...workspaceOperations(workspace),
      ...conversationNavOperations(f, branches),
      ...settingsOperations(f, () => harnessDir),
      ...promptsOperations(prompts, f),
    ]);
    f.registry.install(createFactoryExtension(f.effective, f.paths.promptFile, f.paths.workspace, snippets, factoryRows, branches));
    f.registry.install(createCodingTools({ images: await createNodePhotonImages() }));
    f.registry.install(createTeamExtension(f.rooms, operations.add("team", teamOperations(f))));
    f.registry.install(createPagesExtension(pages, operations));
    f.registry.install(createSubagentExtension(f.effective, operations));
    const cron = createCronExtension(f.store, f.effective, f.paths.workspace, options.cronHeartbeatMs);
    cronService = new CronService(f.store, f.root, f.harness, bgContext, cron.Scheduler, cron.Admit);
    f.registry.install({ ...cron.extension, tools: operations.add("cron", cronOperations(cronService)) });
    await cronService.ensureScheduler();
    registerCoreMetrics(host.metrics, { factory: f, tasks, cron: cronService, clients: () => bridge?.clientCount ?? 0 });
    registerTelemetryMetrics(host.metrics, f.telemetry);
    const moduleHost: HarnessTarget["host"] = {
      harness: f.harness,
      root: f.root,
      store: f.store,
      paths: f.paths,
      context: bgContext,
      files: hostFiles(paths.workspace),
      captures: { add: (capture) => captures.add(capture), take: (name) => captures.take(name) },
      route: (method, path, handler) => host.route(method, path, handler),
      onClose: (listener) => {
        f.onClose.push(listener);
      },
      env: process.env,
      credentials: namedCredentials(process.env, paths.workspace),
    };
    harnessDir = await loadHarnessDir(f.paths.harnessDir, f.paths.workspace, f.registry.snapshot().installed(), { host: moduleHost, operations });
    for (const entry of harnessDir.loaded) {
      f.registry.install(entry.extension);
      for (const extra of entry.extra) f.registry.install(extra);
    }
    for (const error of harnessDir.errors) console.error(`[harness] ${error.file}: ${error.message}`);
    markReloadDone(f.paths.reloadSentinel, f.bootedAt, harnessDir.errors.map((error) => `${error.file}: ${error.message}`));
    pages.start();
    f.onClose.push(() => pages.stop());
    pages.onChange((change) => bridge.push("pages", change));
    f.store.on("change", async (domain) => {
      try {
        bridge.push(`config:${domain}`, { document: f.store.document(domain) });
        if (domain === "settings") {
          await f.settings.apply();
          branchPush = pushBranchTree();
        }
      } catch (error) {
        bridge.push(`config:${domain}`, { problem: (error as Error).message });
      }
    });
  });

  const terminals = new TerminalTable({
    cwd: paths.workspace,
    strip: () => mcpHeaderEnvNames(factory.effective.settings),
    passThrough: () => factory.projectEnvAllow,
  });
  bridge = new WsBridge(factory, operations, policy, terminals, workspace, captures);
  let taskTimer: NodeJS.Timeout | undefined;
  // task-graph changes are bursty during a run; push at most every 250 ms
  await tasks.start(() => {
    if (taskTimer) return;
    taskTimer = setTimeout(() => {
      taskTimer = undefined;
      bridge.push("tasks", tasks.list());
    }, 250);
  });
  const pushBranchTree = () =>
    branches.tree().then((tree) => bridge.push(BRANCHES_TOPIC, tree)).catch((error) => {
      console.error("[branches] push failed", error);
    });
  let branchPush: Promise<void> | undefined;
  // unwatched branches carry only the tree's latestEntryId, so entry bursts refresh it, at most once a second
  let latestTimer: NodeJS.Timeout | undefined;
  const pushLatestEntries = () => {
    if (latestTimer) return;
    latestTimer = setTimeout(() => {
      latestTimer = undefined;
      branchPush = pushBranchTree();
    }, 1000);
    latestTimer.unref();
  };
  const teamFeed = factory.harness.observeCommits({
    advance: (publication) => {
      if (publication.changes.some((change) => change.type === "document" && (change.record.kind === "team.rooms" || change.record.kind === "team.status"))) {
        void factory.rooms.state(factory.harness, bgContext).then((state) => bridge.push("team", state));
      }
      if (publication.changes.some((change) => change.type === "entry")) pushLatestEntries();
      if (publication.changes.some((change) => change.type === "document" && change.record.kind === "team.agents")) {
        branchPush = pushBranchTree();
      }
    },
    end: () => {},
  });
  const onBranchDoc = (change: { kind: string; error?: unknown }) => {
    if (change.kind === "failed") {
      console.error("[branches] watch failed", change.error);
      return Promise.resolve();
    }
    branchPush = pushBranchTree();
    return branchPush;
  };
  const branchFeed = await branches.watch();
  const agentRootFeed = await branches.watchAgentRoots();
  branchFeed.start(onBranchDoc);
  agentRootFeed.start(onBranchDoc);
  const server = createHttpServer({
    clientDist: paths.clientDist,
    health: () => ({ ok: true, bootedAt: factory.bootedAt, pid: process.pid, revision: factory.revision }),
    policy,
    host,
    workspace,
  });
  bridge.attach(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, resolve);
  });
  const port = (server.address() as { port: number }).port;

  return {
    factory,
    cron: cronService,
    pages,
    operations,
    bridge,
    server,
    port,
    async close() {
      clearTimeout(taskTimer);
      teamFeed.detach();
      await branchFeed.stop();
      await agentRootFeed.stop();
      await branchPush;
      terminals.dispose();
      await tasks.stop();
      await bridge.close();
      server.close();
      await factory.close();
    },
  };
}
