import type { Context, JsonValue } from "@earendil-works/chord";
import { defineTool, type ToolControl, type ToolExecutionApi, type ToolExecutionResult, type ToolRegistration } from "@earendil-works/pi-durable";
import { compile, obj, unknown, type Properties, type StaticObject, type Validator } from "@earendil-works/pi-schema";

/** Default cap on serialized agent tool output (UTF-8 bytes). Browser calls ignore this. */
export const DEFAULT_MAX_AGENT_BYTES = 32 * 1024;

/** Floor for per-row `maxAgentBytes` so a truncation envelope always fits. */
export const MIN_MAX_AGENT_BYTES = 256;

const TRUNCATION_HINT =
  "Output exceeded the agent byte budget. Narrow filters or limit, read a smaller slice (offset/limit), or call again with a tighter query.";

const SHORT_HINT = "Output exceeded the agent byte budget. Narrow the query.";

/** The durable task an agent's call runs in. The harness cannot start one for the host, so a browser call has none. */
export type AgentTask = {
  readonly api: ToolExecutionApi;
  readonly context: Context;
  control(request: ToolControl): void;
};

export function agentTask(task: AgentTask | undefined, name: string): AgentTask {
  if (!task) throw new Error(`${name} runs only as an agent's tool call`);
  return task;
}

export type OperationAccess = "read" | "write";

export type Operation = {
  /** `noun_verb`. The agent's tool and the browser's method both carry this name. */
  readonly name: string;
  readonly description: string;
  readonly args: Properties;
  /** Browser and remote read-only keys may call only `read` operations. Defaults to `write`. */
  readonly access?: OperationAccess;
  /** An interrupted agent call may run again after a restart. */
  readonly replay?: "safe";
  /**
   * Cap on serialized agent tool output (UTF-8 bytes). Defaults to {@link DEFAULT_MAX_AGENT_BYTES}.
   * Applied only on the agent tool path; `callFromBrowser` returns the full value.
   */
  readonly maxAgentBytes?: number;
  run(args: any, task: AgentTask | undefined): unknown;
};

export function operationAccess(row: Operation): OperationAccess {
  return row.access ?? "write";
}

export type AgentTruncationEnvelope = {
  truncated: true;
  totalBytes: number;
  shownBytes: number;
  hint: string;
  preview: string;
};

export function operation<const P extends Properties>(row: {
  name: string;
  description: string;
  args: P;
  access?: OperationAccess;
  replay?: "safe";
  maxAgentBytes?: number;
  run(args: StaticObject<P>, task: AgentTask | undefined): unknown;
}): Operation {
  return row;
}

/** Thrown when a read-only browser caller invokes a write-class operation. */
export class ReadOnlyAccessError extends Error {
  constructor(name: string) {
    super(`read-only callers cannot invoke ${name}`);
    this.name = "ReadOnlyAccessError";
  }
}

const NAME = /^[a-z]+(_[a-z]+)+$/;

type Entry = { readonly row: Operation; readonly extension: string; readonly valid: Validator };

function checked(entry: Entry, args: unknown): unknown {
  if (entry.valid.check(args)) return args;
  const [first] = entry.valid.errors(args);
  const field = first?.path.slice(1).replaceAll("/", ".") || "arguments";
  const { name } = entry.row;
  throw new Error(first?.keyword === "required" ? `${name} needs ${field}` : `${name}: ${field}: ${first?.message ?? "invalid"}`);
}

function utf8Prefix(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;
  // If the first excluded byte is a continuation, the cut landed inside a code point — drop back to its lead.
  let end = maxBytes;
  while (end > 0 && end < buf.byteLength && (buf[end]! & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString("utf8");
}

function encodeAgentText(value: unknown): { structured: JsonValue; text: string } {
  const structured = (value === undefined ? null : JSON.parse(JSON.stringify(value))) as JsonValue;
  const text = typeof value === "string" ? value : JSON.stringify(structured, null, 2);
  return { structured, text };
}

function encodeEnvelope(envelope: AgentTruncationEnvelope): string {
  return JSON.stringify(envelope, null, 2);
}

function truncationEnvelope(text: string, totalBytes: number, maxAgentBytes: number): AgentTruncationEnvelope {
  let previewBudget = Math.max(0, maxAgentBytes - 256);
  for (;;) {
    const preview = utf8Prefix(text, previewBudget);
    const shownBytes = Buffer.byteLength(preview, "utf8");
    const envelope: AgentTruncationEnvelope = {
      truncated: true,
      totalBytes,
      shownBytes,
      hint: TRUNCATION_HINT,
      preview,
    };
    const encodedBytes = Buffer.byteLength(encodeEnvelope(envelope), "utf8");
    if (encodedBytes <= maxAgentBytes) return envelope;
    if (previewBudget === 0) {
      return { truncated: true, totalBytes, shownBytes: 0, hint: SHORT_HINT, preview: "" };
    }
    previewBudget = Math.max(0, previewBudget - (encodedBytes - maxAgentBytes) - 16);
  }
}

function toolResult(value: unknown, maxAgentBytes: number): ToolExecutionResult {
  const { structured, text } = encodeAgentText(value);
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= maxAgentBytes) {
    return { output: [{ type: "text", text }], structuredOutput: structured };
  }
  const envelope = truncationEnvelope(text, totalBytes, maxAgentBytes);
  return {
    output: [{ type: "text", text: encodeEnvelope(envelope) }],
    structuredOutput: envelope,
  };
}

function resolvedMaxAgentBytes(row: Operation): number {
  const { maxAgentBytes, name } = row;
  if (maxAgentBytes === undefined) return DEFAULT_MAX_AGENT_BYTES;
  if (!Number.isFinite(maxAgentBytes) || maxAgentBytes < MIN_MAX_AGENT_BYTES) {
    throw new Error(`operation ${name}: maxAgentBytes must be at least ${MIN_MAX_AGENT_BYTES}`);
  }
  return maxAgentBytes;
}

/** A browser call to an operation whose extension is off for the agent it names. */
export class ExtensionOffError extends Error {}

export class Operations {
  readonly #entries = new Map<string, Entry>();

  readonly #extensionOn: (name: string) => boolean;

  constructor(extensionOn: (name: string) => boolean) {
    this.#extensionOn = extensionOn;
  }

  add(extension: string, rows: readonly Operation[]): ToolRegistration<any>[] {
    const taken = new Set(this.#entries.keys());
    for (const row of rows) {
      if (!NAME.test(row.name)) throw new Error(`operation ${row.name} must be named noun_verb, in lower case`);
      if (taken.has(row.name)) throw new Error(`operation ${row.name} already exists`);
      resolvedMaxAgentBytes(row);
      taken.add(row.name);
    }
    return rows.map((row) => {
      this.#entries.set(row.name, { row, extension, valid: compile(obj(row.args)) });
      const maxAgentBytes = resolvedMaxAgentBytes(row);
      return defineTool({
        name: row.name,
        description: row.description,
        parameters: obj(row.args),
        structuredOutputSchema: unknown(),
        ...(row.replay ? { replay: row.replay } : {}),
        execute: async (args, api, context) => {
          let control: ToolControl | undefined;
          const value = await row.run(args, { api, context, control: (request) => void (control = request) });
          return { ...toolResult(value, maxAgentBytes), ...(control ? { control } : {}) };
        },
      });
    });
  }

  rows(): { name: string; extension: string; access: OperationAccess }[] {
    return [...this.#entries.values()].map(({ row, extension }) => ({
      name: row.name,
      extension,
      access: operationAccess(row),
    }));
  }

  accessOf(name: string): OperationAccess {
    const entry = this.#entries.get(name);
    if (!entry) throw new Error(`unknown method ${name}`);
    return operationAccess(entry.row);
  }

  /** The browser is the operator, so its calls follow Lead's switches; a member's overrides shape only that member's tools. */
  async callFromBrowser(name: string, params: unknown, caller: OperationAccess = "write"): Promise<unknown> {
    const entry = this.#entries.get(name);
    if (!entry) throw new Error(`unknown method ${name}`);
    if (!this.#extensionOn(entry.extension)) throw new ExtensionOffError(`extension ${entry.extension} is disabled`);
    if (caller === "read" && operationAccess(entry.row) === "write") throw new ReadOnlyAccessError(name);
    return entry.row.run(checked(entry, params ?? {}), undefined);
  }
}
