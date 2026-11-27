import type { Conversation, Entry, EvalState, Snapshot } from "./types.ts";

/**
 * The checker could not read the state it expects: a seeded file is missing, JSON does not parse, a record has the
 * wrong shape. Reported apart from a task failure, so a wrong path or a changed wire shape never passes silently.
 */
export class StateError extends Error {}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A file the harness guarantees exists. Missing is a checker error, not an agent failure. */
export function readText(snapshot: Snapshot, path: string): string {
  const text = snapshot.get(path);
  if (text === undefined) throw new StateError(`expected file ${path} is missing`);
  return text;
}

export function readJson(snapshot: Snapshot, path: string): unknown {
  const text = readText(snapshot, path);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new StateError(`${path} is not JSON: ${(error as Error).message}`);
  }
}

export function readRecord(snapshot: Snapshot, path: string): Record<string, unknown> {
  const value = readJson(snapshot, path);
  if (!isRecord(value)) throw new StateError(`${path} is not a JSON object`);
  return value;
}

/** Paths added, modified or deleted between two snapshots, sorted. */
export function changedPaths(from: Snapshot, to: Snapshot): string[] {
  const paths = new Set([...from.keys(), ...to.keys()]);
  return [...paths].filter((path) => from.get(path) !== to.get(path)).sort();
}

/** Paths present at the end and absent at the start, under `prefix`. */
export function newPaths(state: Pick<EvalState, "start" | "end">, prefix = ""): string[] {
  return [...state.end.keys()].filter((path) => path.startsWith(prefix) && !state.start.has(path)).sort();
}

/** Dotted leaf paths whose values differ between two JSON values; an added or removed key is its own path. */
export function jsonDiff(before: unknown, after: unknown, at = ""): string[] {
  if (isRecord(before) && isRecord(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].flatMap((key) => jsonDiff(before[key], after[key], at ? `${at}.${key}` : key));
  }
  return JSON.stringify(before) === JSON.stringify(after) ? [] : [at];
}

function message(entry: Entry): Record<string, unknown> | undefined {
  const first = entry.model?.[0];
  return isRecord(first) ? first : undefined;
}

function textParts(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: "text"; text: string } => isRecord(part) && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
}

export function userTexts(conversation: Conversation): string[] {
  return conversation.entries.filter((entry) => entry.kind === "pi.user").map((entry) => textParts(message(entry)?.content));
}

export function assistantTexts(conversation: Conversation): string[] {
  return conversation.entries.filter((entry) => entry.kind === "pi.assistant").map((entry) => textParts(message(entry)?.content));
}

/** The last non-empty assistant text, the answer the operator reads. */
export function finalAnswer(conversation: Conversation): string | undefined {
  return assistantTexts(conversation).filter((text) => text.trim() !== "").at(-1);
}

export type ToolCall = {
  conv: number;
  /** The assistant entry that made the call; calls in one entry were issued together. */
  entryId: number;
  name: string;
  args: unknown;
  result?: { isError: boolean; text: string; childConversation?: number };
};

export function toolCalls(conversation: Conversation): ToolCall[] {
  // Ids are matched to the newest unanswered call with that id: a provider may reuse ids across turns.
  const calls: (ToolCall & { id: string })[] = [];
  for (const entry of conversation.entries) {
    const body = message(entry);
    if (entry.kind === "pi.assistant" && Array.isArray(body?.content)) {
      for (const part of body.content) {
        if (isRecord(part) && part.type === "toolCall" && typeof part.id === "string" && typeof part.name === "string") {
          calls.push({ id: part.id, conv: conversation.id, entryId: entry.id, name: part.name, args: part.arguments });
        }
      }
    } else if (entry.kind === "pi.tool-result" && body && typeof body.toolCallId === "string") {
      const call = calls.findLast((candidate) => candidate.id === body.toolCallId && candidate.result === undefined);
      if (!call) continue;
      const details = isRecord(body.details) ? body.details : {};
      call.result = {
        isError: body.isError === true,
        text: textParts(body.content),
        ...(typeof details.conversationId === "number" ? { childConversation: details.conversationId } : {}),
      };
    }
  }
  return calls.map(({ id: _id, ...call }) => call);
}

/** USD spent on model calls across the trial, or null when no entry reports a cost. */
export function costUsd(conversations: readonly Conversation[]): number | null {
  let total: number | null = null;
  for (const conversation of conversations) {
    for (const entry of conversation.entries) {
      const usage = entry.kind === "pi.assistant" ? message(entry)?.usage : undefined;
      const cost = isRecord(usage) && isRecord(usage.cost) ? usage.cost.total : undefined;
      if (typeof cost === "number") total = (total ?? 0) + cost;
    }
  }
  return total;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** The last `count` tool calls of the root and its children, one line each: where the agent was when it went wrong. */
export function toolTrail(state: Pick<EvalState, "root" | "children">, count = 8): string[] {
  const calls = [state.root, ...state.children].flatMap(toolCalls).sort((a, b) => a.entryId - b.entryId);
  return calls.slice(-count).map((call) => {
    const where = call.conv === state.root.id ? "lead" : `child ${call.conv}`;
    const outcome = call.result === undefined ? "no result" : `${call.result.isError ? "ERROR " : ""}${clip(call.result.text.replace(/\s+/g, " "), 120)}`;
    return `${where} ${call.name}(${clip(JSON.stringify(call.args) ?? "", 160)}) -> ${outcome}`;
  });
}
