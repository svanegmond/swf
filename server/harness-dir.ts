import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { arr, bool, int, map, num, obj, oneOf, opt, str, unknown, type Schema } from "@earendil-works/pi-schema";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import type { Context } from "@earendil-works/chord";
import type { Conversation, Harness, Report } from "@earendil-works/pi-durable";
import type { ConfigStore } from "./config.ts";
import type { HostFiles } from "./host-files.ts";
import type { InputCapture } from "./input-captures.ts";
import type { RouteHandler } from "./host.ts";
import type { Operation, Operations } from "./operations.ts";
import type { Paths } from "./paths.ts";
import * as durable from "@earendil-works/pi-durable";
import type { Extension } from "@earendil-works/pi-durable";
import { describeSchema } from "./config-describe.ts";
import type { NamedCredentials } from "./credential-store.ts";
import { MODEL_FIELD } from "../shared/config-fields.ts";
import { headerValues, mcpSettingsSchema, openRemoteMcp, parseMcpServers, toolDenied } from "./remote-mcp.ts";

/** What a harness_engineering/ module receives beside `workspace` and `host`, so it needs no imports and works in any workspace. */
export const sdk = {
  defineExtension: durable.defineExtension,
  defineTool: durable.defineTool,
  defineTask: durable.defineTask,
  defineDoc: durable.defineDoc,
  section: durable.section,
  hook: harnessHook,
  GenerationTask: durable.GenerationTask,
  runEndTask: durable.runEndTask,
  ToolResultEntry: durable.ToolResultEntry,
  createToolSearchExtension,
  schema: {
    obj, str, num, int, bool, opt, oneOf, arr, map, unknown,
    /** A catalog model ref. The Model page edits it; All settings does not. */
    model: (options: { description: string }) => ({ ...str(options), [MODEL_FIELD]: true as const }),
    /** A list of catalog model refs, edited on the Model page. */
    modelList: (options: { description: string }) => arr({ ...str(), [MODEL_FIELD]: true as const }, options),
  },
  /**
   * RFC 822 messages. `compose({ to, subject, text, inReplyTo, references, attachments: [{ filename, content: Buffer }] })`
   * resolves to the raw message bytes: header encoding, multipart and base64 folding done by nodemailer.
   */
  mail: {
    compose: (options: ConstructorParameters<typeof MailComposer>[0]): Promise<Buffer> => new MailComposer(options).compile().build(),
  },
  /** Streamable HTTP MCP. Copied harness files call this instead of importing the package. */
  remoteMcp: {
    settingsSchema: mcpSettingsSchema,
    parseServers: parseMcpServers,
    headerValues,
    open: openRemoteMcp,
    denied: toolDenied,
  },
};
/** What an extension may reach in the running host. All of it is also available to the agent's own tools through the harness. */
export type HostApi = {
  harness: Harness;
  root: Conversation;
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
  /** Called with every pi-durable report. */
  onReport(listener: (report: Report) => void): void;
  /** Run when the factory closes. Remote MCP sessions use this to drop the GET stream. */
  onClose(listener: () => void | Promise<void>): void;
  env: NodeJS.ProcessEnv;
  /** Named secrets in the factory's credentials file (SWF_CREDENTIALS_FILE), outside settings and the workspace. Remote MCP headers read them. */
  credentials: NamedCredentials;
};
export type HarnessSdk = typeof sdk & { workspace: string; host: HostApi };
export type HarnessTarget = { host: Omit<HostApi, "operation">; operations: Operations };

export type HarnessModuleResult = {
  name: string;
  title?: string;
  description?: string;
  extension: Extension;
  /** More extensions the module needs installed alongside it, such as tool search. */
  extra?: Extension[];
  /** Optional settings stored under extensionSettings.<name> in settings.json. Every property needs a description. */
  settings?: Schema;
};
export type LoadedHarness = { name: string; title: string; description: string; file: string; extension: Extension; extra: Extension[] };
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
      const host: HostApi = { ...target.host, operation: (row) => void rows.push(parseModuleRow(row)) };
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
      const tools = target.operations.add(made.name, rows);
      if (made.settings !== undefined) target.host.store.registerExtensionSettings(made.name, made.settings as Record<string, unknown>);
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
