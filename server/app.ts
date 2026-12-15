import type { Server } from "node:http";
import type { Models } from "@earendil-works/pi-ai";
import type { Extension, Storage } from "@earendil-works/pi-durable";
import { createPagesExtension } from "./extensions/pages.ts";
import { createSubagentExtension } from "./extensions/subagent.ts";
import { factoryControlOperations } from "./extensions/factory-control.ts";
import { createFactoryExtension } from "./extensions/factory.ts";
import { createTeamExtension } from "./extensions/team.ts";
import { createBashTool, createCodingTools } from "@earendil-works/pi-durable/tools";
import { offerTools } from "./tool-offer.ts";
import { CallerTokens } from "./shell-caller.ts";
import { delimiter, join } from "node:path";
import { ContextService } from "./context.ts";
import { CronService, createCronExtension, cronOperations } from "./extensions/cron.ts";
import { Andon } from "./andon.ts";
import { FollowMain, followTarget } from "./follow-main.ts";
import { markReloadDone, readSentinel, reloadGate, requestReload } from "./extensions/reload.ts";
import { SnippetsService } from "./snippets.ts";
import { TasksService } from "./tasks.ts";
import { loadHarnessDir, moduleHost, type HarnessLoad } from "./harness-dir.ts";
import { HostRegistry } from "./host.ts";
import { Operations } from "./operations.ts";
import type { EffectiveSettings } from "./effective-settings.ts";
import { registerCoreMetrics } from "./metrics-core.ts";
import { registerTelemetryMetrics } from "./telemetry-metrics.ts";
import { policyFromEnv } from "./security.ts";
import { context as bgContext, type Factory, openFactory } from "./factory.ts";
import { createHttpServer } from "./http.ts";
import { nodeImages } from "./images.ts";
import { CODE_ROOT, type Paths, readInstance } from "./paths.ts";

/** Directory of an optional `swf` command; every agent shell has it on PATH. */
const SWF_BIN = join(CODE_ROOT, "tools", "swf", "dist");
import { Collections, collectionOperations } from "./collections.ts";
import { PagesService } from "./pages.ts";
import { WorkspaceService } from "./workspace.ts";
import { conversationNavOperations } from "./conversation-nav-rpc.ts";
import { BranchService } from "./branches.ts";
import { coreOperations } from "./rpc.ts";
import { settingsOperations } from "./rpc-config.ts";
import { workspaceOperations } from "./rpc-workspace.ts";
import { PromptsService } from "./prompts.ts";
import { promptsOperations } from "./rpc-prompts.ts";
import { operatorOperations, teamOperations } from "./rpc-team.ts";
import { AGENT_SURFACE_TOPIC, BRANCHES_TOPIC, FOCUS_TOPIC, type AgentSurfacePush, type FocusPushSelection } from "../shared/protocol.ts";
import { InputCaptures } from "./input-captures.ts";
import { WsBridge } from "./ws.ts";
import { PtyTable } from "./pty.ts";
import { parseProjectEnvAllow } from "./project-env-allow.ts";
import { ptyRoute } from "./pty-route.ts";
import { projectCommandEnv } from "./project-env.ts";
import { mcpHeaderEnvNames } from "./remote-mcp.ts";
import { attachUpgrades } from "./upgrade.ts";

export type App = {
  factory: Factory;
  cron: CronService;
  andon: Andon;
  pages: PagesService;
  operations: Operations;
  bridge: WsBridge;
  server: Server;
  port: number;
  close(): Promise<void>;
};

type AppOptions = { exit?: (code: number) => void; paths: Paths; port: number; host?: string; storage?: Storage; models?: Models; cronHeartbeatMs?: number };

/** Everything the process runs: harness + extensions + HTTP/WS. Tests and server/index.ts both start it here. */
export async function startApp(options: AppOptions): Promise<App> {
  const { paths } = options;
  const pages = new PagesService(paths.pagesDir);
  const workspace = new WorkspaceService(paths.workspace);
  const snippets = new SnippetsService(paths.snippetsDir);
  let effective!: EffectiveSettings;
  const operations = new Operations((name) => effective.extensionOn(name));
  const collections = new Collections(operations, paths.workspace);
  const host = new HostRegistry();
  const policy = policyFromEnv(readInstance(paths));
  let bridge!: WsBridge;
  let captures!: InputCaptures;
  let branches!: BranchService;

  let cronService!: CronService;
  let andon!: Andon;
  let tasks!: TasksService;
  let harnessDir: HarnessLoad = { loaded: [], errors: [] };
  const tokens = new CallerTokens();
  /** Set once the server listens; every shell gets SWF_URL and its conversation's SWF_TOKEN. */
  let shellUrl: string | undefined;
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
      ...operatorOperations(f),
      ...collectionOperations(collections, operations, async (seat) => {
        const conversation = await f.harness.conversation(seat, bgContext);
        if (!conversation) throw new Error(`no conversation ${seat}`);
        return (await conversation.agent(bgContext)).callable.map((tool) => tool.name);
      }),
    ]);
    // A factory with no shell (coding-tools off) has no `swf call`, so it declares every tool.
    const { loaded } = f.effective.settings.tools;
    const offered = f.effective.settings.extensions["coding-tools"] === false ? ["*"] : loaded;
    const install = (extension: Extension): void => f.registry.install(offerTools(extension, offered));
    install(createFactoryExtension(f.effective, f.paths.promptFile, f.paths.workspace, snippets, factoryRows, branches));
    const coding = createCodingTools({ images: await nodeImages() });
    const bash = createBashTool({
      prepare: async (execution, api) => {
        execution.env.PATH = `${SWF_BIN}${delimiter}${execution.env.PATH ?? process.env.PATH ?? ""}`;
        if (shellUrl !== undefined) execution.env.SWF_URL = shellUrl;
        execution.env.SWF_TOKEN = tokens.mint(api.conversationId);
      },
    });
    install({ ...coding, tools: (coding.tools ?? []).map((tool) => (tool.name === "bash" ? bash : tool)) });
    install(createTeamExtension(f.rooms, operations.add("team", teamOperations(f))));
    install(createPagesExtension(pages, operations));
    install(createSubagentExtension(f.effective, operations));
    const cron = createCronExtension(f.store, f.effective, f.paths.workspace, (name, args) => operations.callFromBrowser(name, args), options.cronHeartbeatMs);
    cronService = new CronService(f.store, await f.harness.root(bgContext), f.harness, bgContext, cron.Scheduler, cron.Admit);
    install({ ...cron.extension, tools: operations.add("cron", cronOperations(cronService)) });
    await cronService.ensureScheduler();
    registerCoreMetrics(host.metrics, { factory: f, tasks, cron: cronService, clients: () => bridge?.clientCount ?? 0 });
    registerTelemetryMetrics(host.metrics, f.telemetry);
    const modules = moduleHost({
      harness: f.harness,
      root: () => f.root,
      store: f.store,
      paths: f.paths,
      captures,
      collections,
      operations,
      route: (method, path, handler) => host.route(method, path, handler),
      onClose: (listener) => {
        f.onClose.push(listener);
      },
    });
    harnessDir = await loadHarnessDir(f.paths.harnessDir, f.paths.workspace, f.registry.snapshot().installed(), { host: modules, operations, collections });
    for (const entry of harnessDir.loaded) {
      f.registry.install(entry.extension);
      for (const extra of entry.extra) f.registry.install(extra);
    }
    for (const error of harnessDir.errors) console.error(`[harness] ${error.file}: ${error.message}`);
    markReloadDone(f.paths.reloadSentinel, f.bootedAt, harnessDir.errors.map((error) => `${error.file}: ${error.message}`));
    const exit = options.exit ?? ((code) => process.exit(code));
    const gate = reloadGate(CODE_ROOT, { workspace: f.paths.workspace, operations, installed: () => f.registry.snapshot().installed() });
    const follower = new FollowMain({
      ...followTarget(CODE_ROOT, f.paths.workspace),
      stateFile: f.paths.followMainState,
      settings: () => f.effective.settings.followMain,
      gate: () => gate().then(() => undefined, (error: Error) => error.message),
      restart: (reason) => requestReload(f.paths.reloadSentinel, exit, 0, reason, 1500),
      reloadPending: () => readSentinel(f.paths.reloadSentinel)?.state === "requested",
    });
    follower.start();
    f.onClose.push(() => follower.stop());
    const trips = host.metrics.counter("swf_andon_trips_total", "Andon clues that began standing, by kind (a clue that stays tripped counts once)", "public");
    // Series exist from boot, so increase() sees a kind's first trip: the kinds an alert rule names.
    for (const kind of ["CONTEXT_OVER_BUDGET", "CACHE_REWRITE", "STALLED_BEAD", "PAD_OVER_SIZE"]) trips.inc({ kind }, 0);
    andon = new Andon({ onTrip: (clue) => trips.inc({ kind: clue.kind }), factory: f, tasks: () => tasks.list(), stateFile: f.paths.andonState, dbFile: f.paths.dbFile, followFile: f.paths.followMainState, cwd: () => f.effective.settings.cwd ?? f.paths.workspace });
    andon.start();
    f.onClose.push(() => andon.stop());
    pages.start();
    f.onClose.push(() => pages.stop());
    pages.onChange((change) => bridge.push("pages", change));
    collections.start();
    f.onClose.push(() => collections.stop());
    collections.onChange((push) => bridge.push("collections", push));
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

  bridge = new WsBridge(factory, operations, workspace, captures);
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
      if (publication.changes.some((change) => change.type === "document" && ["team.rooms", "team.status", "team.operator"].includes(change.record.kind))) {
        // A commit can land as the app closes; the read then fails on the closed session and there is no one to push to.
        void factory.rooms.state(factory.harness, bgContext).then((state) => bridge.push("team", state), () => {});
      }
      if (publication.changes.some((change) => change.type === "entry")) {
        pushLatestEntries();
      }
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
  const pty = ptyRoute(new PtyTable({
    cwd: paths.workspace,
    env: () => projectCommandEnv(process.env, undefined, true, mcpHeaderEnvNames(factory.effective.settings), parseProjectEnvAllow(process.env)),
  }));
  attachUpgrades(server, policy, tokens, [{ path: "/ws", role: "any", shellToken: true, accept: (request, socket, head, auth) => bridge.accept(request, socket, head, auth.as) }, pty]);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, resolve);
  });
  const port = (server.address() as { port: number }).port;
  shellUrl = `http://127.0.0.1:${port}`;

  return {
    factory,
    cron: cronService,
    andon,
    pages,
    operations,
    bridge,
    server,
    port,
    async close() {
      clearTimeout(taskTimer);
      clearTimeout(latestTimer);
      teamFeed.detach();
      await branchFeed.stop();
      await agentRootFeed.stop();
      await branchPush;
      await tasks.stop();
      await bridge.close();
      pty.close();
      server.close();
      await factory.close();
    },
  };
}
