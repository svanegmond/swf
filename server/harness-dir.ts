import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { arr, bool, int, map, num, obj, oneOf, opt, str, unknown, type Schema } from "@earendil-works/pi-schema";
import MailComposer from "nodemailer/lib/mail-composer/index.js";

import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Conversation, Harness } from "@earendil-works/pi-durable";
import type { ConfigStore } from "./config.ts";
import { hostFiles, type HostFiles } from "./host-files.ts";
import type { InputCapture, InputCaptures } from "./input-captures.ts";
import type { RouteHandler } from "./host.ts";
import type { Collections } from "./collections.ts";
import type { Operation, Operations } from "./operations.ts";
import type { Paths } from "./paths.ts";
import * as durable from "@earendil-works/pi-durable";
import type { Extension } from "@earendil-works/pi-durable";
import { describeSchema } from "./config-describe.ts";
import { namedCredentials, type NamedCredentials } from "./credential-store.ts";
import { headerValues, mcpSettingsSchema, mcpSettingsProblem, openRemoteMcp, parseMcpServers, toolDenied } from "./remote-mcp.ts";
import { seatStatus } from "../shared/board-status.ts";
import { TeamAgents } from "./team.ts";

/** What a harness_engineering/ module receives beside `workspace` and `host`, so it needs no imports and works in any workspace. */
const sdk = {
  defineExtension: durable.defineExtension,
  defineTool: durable.defineTool,
  defineTask: durable.defineTask,
  defineDoc: durable.defineDoc,
  section: durable.section,
  hook: harnessHook,
  GenerationTask: durable.GenerationTask,
  hookTask: durable.hookTask,
  schema: {
    obj, str, num, int, bool, opt, oneOf, arr, map, unknown,
  },
  /**
   * RFC 822 messages. `compose({ to, subject, text, inReplyTo, references, attachments: [{ filename, content: Buffer }] })`
   * resolves to the raw message bytes: header encoding, multipart and base64 folding done by nodemailer.
   */
  mail: {
    compose: (options: ConstructorParameters<typeof MailComposer>[0]): Promise<Buffer> => new MailComposer(options).compile().build(),
  },
  /** The Board's status rule, the one the client calls: `seatStatus(run, decisions, line?)` is `{ status, line }`. `run` is a `conversation_run` result. */
  seatStatus,
  /** Streamable HTTP MCP. Copied harness files call this instead of importing the package. */
  remoteMcp: {
    settingsSchema: mcpSettingsSchema,
    settingsProblem: mcpSettingsProblem,
    parseServers: parseMcpServers,
    headerValues,
    open: openRemoteMcp,
    denied: toolDenied,
  },
};
/** What an extension may reach in the running host. `root` is Lead's current conversation and is read live (a rewrite swaps it). All of it is also available to the agent's own tools through the harness. */
type HostApi = {
  harness: Harness;
  root: Conversation;
  /** The conversation of a team seat by handle ("lead" is `root` now). Throws when the roster has no such seat or it has no conversation yet. */
  seat(handle: string): Promise<Conversation>;
  store: ConfigStore;
  paths: Paths;
  context: Context;
  /** Register an HTTP route under /x/. Host, Origin and token checks run before the handler. */
  route(method: string, path: string, handler: RouteHandler): void;
  /**
   * Lift a credential out of what the human types before it reaches the transcript. `add` registers a pattern; the value
   * is written to `saveTo` or held for `take(name)`, and the transcript shows `[captured: name]` instead.
   */
  captures: { add(capture: InputCapture): void; take(name: string): string | undefined };
  /** Move bytes in and out of the workspace, capped at 5 MB a call. Refuses paths outside it and anything in .swf or .git, so a module cannot read the factory's credentials. */
  files: HostFiles;
  /**
   * Add an operation `{ name, description, args, run(args, task), maxAgentBytes? }`, named noun_verb. It becomes a tool of
   * this module's extension and a browser method of the same name. `task` is the agent's durable task, and undefined for a
   * browser call. `maxAgentBytes` caps agent tool output only (default 32 KiB); browser calls stay full-fidelity.
   */
  operation(row: Operation): void;
  /**
   * Say that a collection (declared in the module's `collections`), or one item of it, changed, so the browser refetches it.
   * Ids only; changes are batched. Throws for an id no module declared.
   */
  collections: { changed(id: string, item?: string): void };

  /**
   * Run an operation (tasks_list, conversation_branches, context_info, ...) by name and return its result,
   * so a module composes what the factory already reports. It runs as a browser call
   * does, with no agent task, so an operation that defaults to the calling conversation needs it passed. Args must be plain JSON, and calls nest at most 4 deep.
   */
  call(name: string, args?: Record<string, unknown>): Promise<unknown>;

  /** Run when the factory closes. Remote MCP sessions use this to drop the GET stream. */
  onClose(listener: () => void | Promise<void>): void;
  env: NodeJS.ProcessEnv;
  /** Named secrets in the factory's credentials file (SWF_CREDENTIALS_FILE), outside settings and the workspace. Remote MCP headers read them. */
  credentials: NamedCredentials;
};
export type HarnessTarget = { host: Omit<HostApi, "operation">; operations: Operations; collections: Collections };

const MAX_CALL_DEPTH = 4;
const callDepth = new AsyncLocalStorage<number>();

/** Plain JSON only: no functions, undefined, symbols, bigint, class instances, non-finite numbers or cycles (depth-capped). */
function isJson(value: unknown, depth: number): boolean {
  if (depth > 32) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJson(item, depth + 1));
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  return Object.values(value).every((item) => isJson(item, depth + 1));
}

/** `host.call`: one operation as the browser calls it (Lead's switches apply, no agent task), at most MAX_CALL_DEPTH calls deep so a module op that reaches itself, directly or through collection_read, ends in an error. */
async function hostCall(operations: Operations, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  if (typeof args !== "object" || args === null || Array.isArray(args) || !isJson(args, 0)) throw new Error(`host.call ${name}: args must be a JSON object`);
  const depth = callDepth.getStore() ?? 0;
  if (depth >= MAX_CALL_DEPTH) throw new Error(`host.call ${name}: calls are nested ${MAX_CALL_DEPTH} deep; an operation that calls itself is refused`);
  return callDepth.run(depth + 1, () => operations.callFromBrowser(name, args));
}

/** The host modules load into, at boot and in the reload check's dry-load; only these parts differ between the two. */
export function moduleHost(parts: Pick<HostApi, "harness" | "store" | "paths" | "route" | "onClose"> & { root: () => Conversation } & { captures: InputCaptures; collections: Collections; operations: Operations }): HarnessTarget["host"] {
  const { captures, paths, collections, operations, root, ...rest } = parts;
  return {
    ...rest,
    get root() {
      return root();
    },
    paths,
    seat: async (handle) => {
      const id = (await rest.harness.snapshot(TeamAgents, BACKGROUND_CONTEXT))?.[handle];
      const conversation = id === undefined ? undefined : await rest.harness.conversation(id, BACKGROUND_CONTEXT);
      if (!conversation) throw new Error(`no seat "${handle}" has a conversation (the roster is settings.team.members, and a member's conversation starts when it is added)`);
      return conversation;
    },
    call: (name, args) => hostCall(operations, name, args),
    collections: { changed: (id, item) => collections.changed(id, item) },
    context: BACKGROUND_CONTEXT,
    files: hostFiles(paths.workspace),
    captures: { add: (capture) => captures.add(capture), take: (name) => captures.take(name) },
    env: process.env,
    credentials: namedCredentials(process.env, paths.workspace),
  };
}

type HarnessModuleResult = {
  name: string;
  title?: string;
  description?: string;
  extension: Extension;
  /** More extensions the module needs installed alongside it, such as tool search. */
  extra?: Extension[];
  /** Optional settings stored under extensionSettings.<name> in settings.json. Every property needs a description. */
  settings?: Schema;
  /** Collections the Navigator shows. Their list, get and action operations are ones the module adds with `host.operation` or a built-in. */
  collections?: unknown[];
  /** Rules across the settings the schema cannot state; the message makes a save fail instead of the module failing at load. */
  settingsProblem?: (value: unknown) => string | undefined;
};
type LoadedHarness = { name: string; title: string; description: string; file: string; extension: Extension; extra: Extension[] };
export type HarnessLoad = { loaded: LoadedHarness[]; errors: { file: string; message: string }[] };

const NAME = /^[a-z][a-z0-9_-]{0,40}$/;

function parseModuleRow(row: unknown): Operation {
  const { name, description, args, run }: Partial<Record<keyof Operation, unknown>> = typeof row === "object" && row !== null ? row : {};
  const fields = typeof args === "object" && args !== null ? Object.values(args) : undefined;
  if (typeof name !== "string" || typeof description !== "string" || typeof run !== "function" || !fields?.every((field) => typeof field === "object" && field !== null)) {
    throw new Error("host.operation takes { name, description, args, run(args, task) }, where args maps each argument to its schema and is not wrapped in schema.obj()");
  }
  return row as Operation;
}

/** Harness modules may not register ToolTask hooks; path policy lives in the factory extension only. */
function harnessHook(task: unknown, handler: unknown) {
  if (task === durable.ToolTask) {
    throw new Error("harness modules must not register ToolTask hooks");
  }
  return durable.hook(task as Parameters<typeof durable.hook>[0], handler as Parameters<typeof durable.hook>[1]);
}

/**
 * Load every harness_engineering/*.ts as an extension. A module's default export is `(sdk) => ({ name, title?, description?, extension })`.
 * A module that throws, names itself badly or twice, or registers a tool name another extension has, is reported and skipped;
 * the rest still load. Duplicates are refused here, so no module's tool takes over a name another extension's tool already has.
 * Extensions are read at boot: factory_reload picks up changes.
 */
export async function loadHarnessDir(dir: string, workspace: string, installed: readonly { name: string; tools?: readonly { name: string }[] }[], target: HarnessTarget): Promise<HarnessLoad> {
  const result: HarnessLoad = { loaded: [], errors: [] };
  if (!existsSync(dir)) return result;
  target.host.store.resetExtensionSettings();
  const names = new Set(installed.map((extension) => extension.name));
  const toolOwners = new Map(installed.flatMap((extension) => (extension.tools ?? []).map((tool) => [tool.name, extension.name] as const)));
  // files starting with _ are helpers a module imports, not extensions
  for (const file of readdirSync(dir).filter((entry) => /\.(ts|mjs|js)$/.test(entry) && !entry.startsWith("_") && !/\.test\./.test(entry)).sort()) {
    const path = join(dir, file);
    try {
      const module = await import(`${pathToFileURL(path).href}?m=${Math.round(statSync(path).mtimeMs)}`);
      const factory = module.default;
      if (typeof factory !== "function") throw new Error("the default export must be a function (sdk) => ({ name, extension })");
      const rows: Operation[] = [];
      const host: HostApi = { ...target.host, get root() { return target.host.root; }, operation: (row) => void rows.push(parseModuleRow(row)) };
      const made = (await factory({ ...sdk, workspace, host })) as HarnessModuleResult;
      if (!made || typeof made.name !== "string" || !NAME.test(made.name)) throw new Error(`name must match ${NAME}`);
      if (names.has(made.name)) throw new Error(`an extension named "${made.name}" already exists`);
      if (!made.extension || made.extension.name !== made.name) throw new Error("extension.name must equal name");
      if (made.settings !== undefined) describeSchema(made.settings as Record<string, unknown>);
      const claimed = new Map<string, string>();
      const claims = [made.extension, ...(made.extra ?? [])].flatMap((extension) => (extension.tools ?? []).map((tool) => [tool.name, extension.name] as const));
      for (const [tool, extension] of [...claims, ...rows.map((row) => [row.name, made.name] as const)]) {
        const owner = toolOwners.get(tool) ?? claimed.get(tool);
        if (owner !== undefined) throw new Error(`extensions ${owner} and ${extension} both register a tool named ${tool}; rename one`);
        claimed.set(tool, extension);
      }
      const register = made.collections === undefined ? undefined : target.collections.prepare(made.name, made.collections, rows);
      const tools = target.operations.add(made.name, rows);
      register?.();
      if (made.settings !== undefined) target.host.store.registerExtensionSettings(made.name, made.settings as Record<string, unknown>, made.settingsProblem);
      names.add(made.name);
      for (const [tool, extension] of claimed) toolOwners.set(tool, extension);
      const extension = tools.length ? { ...made.extension, tools: [...(made.extension.tools ?? []), ...tools] } : made.extension;
      result.loaded.push({ name: made.name, title: made.title ?? made.name, description: made.description ?? "A harness extension from harness_engineering/.", file, extension, extra: made.extra ?? [] });
    } catch (error) {
      result.errors.push({ file, message: (error as Error).message });
    }
  }
  return result;
}
