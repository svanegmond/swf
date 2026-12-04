/** Wire protocol between the browser and the server. JSON text frames over one WebSocket at /ws. */

import type { BranchTree } from "./branches.ts";
import type { CompactionPolicy, ConfigPush, CronJob } from "./config-types.ts";
import type { TeamState } from "./team.ts";

/** Why the server refused an RPC, when the client acts on it. */
export type RpcErrorCode = "extension-off" | "read-only";

export type WireOp = readonly unknown[];

/** One block in a resolved user message the model can see. */
export type UserSubmitPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };

/** Composer submit: text plus workspace attachment paths (bytes read on the server). */
export type ChatSubmitPayload = { readonly text: string; readonly attachments?: readonly string[] };

/** WebSocket submit body before the server resolves it to durable user input. */
export type SubmitWireContent = string | ChatSubmitPayload | UserSubmitPart[];

function parseUserSubmitParts(value: unknown[]): UserSubmitPart[] | undefined {
  const parts: UserSubmitPart[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return undefined;
    const row = item as Record<string, unknown>;
    if (row.type === "text") {
      if (typeof row.text !== "string") return undefined;
      parts.push({ type: "text", text: row.text });
      continue;
    }
    if (row.type === "image") {
      if (typeof row.data !== "string" || typeof row.mimeType !== "string") return undefined;
      parts.push({ type: "image", data: row.data, mimeType: row.mimeType });
      continue;
    }
    return undefined;
  }
  return parts;
}

export function isEmptySubmitWire(content: SubmitWireContent): boolean {
  if (typeof content === "string") return content.trim() === "";
  if (Array.isArray(content)) {
    if (content.length === 0) return true;
    return content.every((part) => part.type === "text" && part.text.trim() === "");
  }
  const text = content.text.trim();
  const count = content.attachments?.length ?? 0;
  return text === "" && count === 0;
}

export function parseSubmitWireContent(value: unknown): SubmitWireContent | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return parseUserSubmitParts(value);
  if (typeof value === "object" && value !== null) {
    const row = value as Record<string, unknown>;
    if (typeof row.text !== "string") return undefined;
    const attachments: string[] = [];
    if (row.attachments !== undefined) {
      if (!Array.isArray(row.attachments)) return undefined;
      for (const item of row.attachments) {
        if (typeof item !== "string") return undefined;
        attachments.push(item);
      }
    }
    return { text: row.text, ...(attachments.length > 0 ? { attachments } : {}) };
  }
  return undefined;
}

export type ClientMessage =
  /** Start (or restart, after a drop) a watch of a conversation; `from` is ConversationTranscript.resume.from. */
  | { t: "watch"; conv: number | "root"; from?: number }
  | { t: "unwatch"; conv: number }
  /** `conv` defaults to the factory root. */
  | { t: "submit"; content: SubmitWireContent; whenBusy?: "steer" | "followUp"; conv?: number }
  | { t: "abort"; conv?: number }
  /** Stop and send now: abort the run (withdrawing queued inputs), mark its unanswered input stopped, then submit. */
  | { t: "interrupt"; content: SubmitWireContent; conv?: number }
  | { t: "continue"; conv?: number }
  | { t: "dismiss-failure"; taskId: number; conv?: number }
  | { t: "rpc"; id: number; method: string; params?: unknown }
  | TermClientMessage;

export type TermClientMessage =
  | { t: "term.open"; cols: number; rows: number }
  | { t: "term.input"; data: string }
  | { t: "term.resize"; cols: number; rows: number }
  | { t: "term.close" };

export type TermServerMessage =
  | { t: "term.ready"; pid: number; cwd: string; cols: number; rows: number; backlog: string; generation: number; restarted: boolean }
  | { t: "term.data"; data: string }
  | { t: "term.exit"; code: number | null; pid: number; generation: number }
  | { t: "term.error"; message: string };

/** Where a provider's credential came from: the egress router's grant, a stored OAuth login, or the SWF_INFERENCE_API_KEY direct key. */
export type ProviderSource = "router" | "login" | "key";
/** One record per provider the factory serves. Shipped on WebSocket hello after reconnect and on factory_status RPC; inference mounts update without a client push. */
export type EnabledProvider = { readonly provider: string; readonly source: ProviderSource };

export type ServerMessage =
  | { t: "hello"; rootId: number; bootedAt: number; providers: readonly EnabledProvider[] }
  | TermServerMessage
  /** The first ops of a watch are [["r", view]]; later ones patch it. Apply with chord's applyImmutable. */
  | { t: "ops"; conv: number; ops: WireOp[] }
  | { t: "rpc"; id: number; ok: true; result: unknown }
  | { t: "rpc"; id: number; ok: false; error: string; code?: RpcErrorCode }
  /** Server-initiated state: pages, config domains, status. */
  | { t: "push"; topic: string; data: unknown };

export type PromptLayerKind = "base" | "agent" | "snippet" | "skills" | "extension" | "conversation" | "project";

export type PromptLayerSummary = {
  name: string;
  kind: PromptLayerKind;
  sourcePath: string | null;
  overridden: boolean;
  editable: boolean;
  templateChars: number;
  renderedChars: number;
};

export type PromptLayer = PromptLayerSummary & {
  renderedText: string;
  rawTemplate: string;
};

export type AgentPromptLayers = { handle: string; layers: PromptLayer[] };

export type AgentPromptInventory = { handle: string; layers: PromptLayerSummary[] };

export type PromptLayerMutation = { handle: string; name: string; layer: PromptLayerSummary };

export type UnionSnippet = { name: string; source: "inline" | "file"; text: string };

export type SnippetsList = { snippets: UnionSnippet[] };

/** Create/update return only — not list or push wire. */
export type PageInfo = { path: string; title: string; excerpt: string; mtimeMs: number; size: number };

export type PageListEntry =
  | { path: string; kind: "dir" }
  | { path: string; kind: "page"; mtimeMs: number; size: number };

export type PageIndexRow = { path: string; mtimeMs: number; size: number };

export type PageListDrill = { entries: PageListEntry[]; truncated?: boolean };

export type PageListIndex = { pages: PageIndexRow[]; truncated?: boolean };

export type PagesIndexPush = { changed: string[]; updates: PageIndexRow[] };

/** A file or folder under the workspace root. `path` is relative, `/`-separated, and has no leading slash. */
export type WorkspaceEntry = {
  path: string;
  name: string;
} & ({ kind: "dir" } | { kind: "file"; size: number });

export type WorkspaceList = { entries: WorkspaceEntry[]; truncated?: boolean };

export type WorkspaceText = { path: string; content: string; mtimeMs: number; encoding: "utf8" };
export type WorkspaceBinary = { path: string; binary: true; mtimeMs: number; size: number };
export type WorkspaceRead = WorkspaceText | WorkspaceBinary;

/** One path from `git status --porcelain`. `status` is the two-character XY code. */
export type GitChange = { path: string; status: string };

/** Unified diff for one workspace path. `patch` is empty when git reports no difference. */
export type DiffText = { path: string; patch: string };

export const AGENT_SURFACE_VIEW_ID = "agent-surface";
export const AGENT_SURFACE_TOPIC = "agent-surface";
export const SURFACE_FILE_SUFFIX = ".surface.json";
export const FOCUS_TOPIC = "focus";
export const BRANCHES_TOPIC = "branches";

export type FocusPushSelection =
  | { readonly kind: "view"; readonly id: string }
  | { readonly kind: "file"; readonly path: string };

/** A path relative to pages/ with no empty, `.`, `..`, or dot-prefixed segment. */
export function isPagesRelativePath(rel: string): boolean {
  return rel !== "" && !rel.split("/").some((part) => part === "" || part === "." || part === ".." || part.startsWith("."));
}

function isPagesPath(path: string): boolean {
  return path.startsWith("pages/") && isPagesRelativePath(path.slice("pages/".length));
}

export function isSurfaceFilePath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  return isPagesPath(normalized) && normalized.endsWith(SURFACE_FILE_SUFFIX);
}

export function parseFocusPush(topic: string, data: unknown): FocusPushSelection | undefined {
  if (topic !== FOCUS_TOPIC || !isRecord(data) || typeof data.kind !== "string") return undefined;
  if (data.kind === "view") {
    if (!hasOnly(data, ["kind", "id"]) || typeof data.id !== "string" || data.id === "") return undefined;
    return { kind: "view", id: data.id };
  }
  if (data.kind === "file") {
    if (!hasOnly(data, ["kind", "path"]) || typeof data.path !== "string" || !isPagesPath(data.path)) return undefined;
    return { kind: "file", path: data.path };
  }
  return undefined;
}

export const SURFACE_INPUT_KINDS = ["text", "heading", "fields", "markdown", "status", "callout", "section"] as const;

export const SURFACE_TONES = ["neutral", "accent", "success", "danger"] as const;

export type SurfaceTone = (typeof SURFACE_TONES)[number];

export type SurfaceLeaf =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "fields"; readonly rows: readonly { readonly label: string; readonly value: string }[] }
  | { readonly kind: "markdown"; readonly markdown: string }
  | { readonly kind: "status"; readonly label: string; readonly tone: SurfaceTone; readonly detail?: string }
  | { readonly kind: "callout"; readonly tone: SurfaceTone; readonly title?: string; readonly markdown: string };

export type SurfaceSection = {
  readonly kind: "section";
  readonly title: string;
  readonly blocks: readonly SurfaceLeaf[];
};

export type SurfaceBlock = SurfaceLeaf | SurfaceSection;

export const SURFACE_KIND_HELP = {
  text: '{kind:"text", text}',
  heading: '{kind:"heading", text}',
  fields: '{kind:"fields", rows:[{label, value}]}',
  markdown: '{kind:"markdown", markdown}',
  status: '{kind:"status", label, tone, detail?}',
  callout: '{kind:"callout", tone, title?, markdown}',
  section: '{kind:"section", title, blocks:[leaf]}',
} as const satisfies Record<(typeof SURFACE_INPUT_KINDS)[number], string>;

export type AgentSurfacePush = {
  readonly blocks: readonly SurfaceBlock[];
};

export type TaskRow = {
  id: number;
  kind: string;
  label: string;
  conversationId: number;
  owner: number | null;
  background: boolean;
  abortRequested: boolean;
  status: string;
  phase: string | null;
  until: number | null;
  waitingOn: number[];
  blocked: string | null;
  /** Conversations this task owns: a subagent's or background agent's conversation. */
  conversations: number[];
};

export type ContextInfo = {
  model: { provider: string; modelId: string } | null;
  tokens: number;
  contextWindow: number | null;
  percent: number | null;
  compaction: CompactionPolicy;
  compactions: number;
  compacting: boolean;
};

export type HarnessExtensionInfo = {
  name: string;
  title: string;
  description: string;
  source: string;
  locked: boolean;
  enabled: boolean;
  tools: string[];
};

export type HarnessListResult = {
  extensions: HarnessExtensionInfo[];
  errors: { file: string; message: string }[];
  directory: string;
};

export type CronRun = {
  at: number;
  status: string;
  manual?: boolean;
  detail?: string;
  runAs?: string;
  conversationId?: number;
  requestId?: string;
};

export type CronStatusJob = Partial<CronJob> & {
  name: string;
  lastFired?: number | null;
  nextAt?: number | null;
  lastRun?: CronRun | null;
  skipStreak?: number;
};

export type CronStatus = {
  schedulerTasks?: number;
  problem?: string;
  jobs?: CronStatusJob[];
};

export type TopicMap = {
  pages: PagesIndexPush;
  [BRANCHES_TOPIC]: BranchTree;
  team: TeamState;
  tasks: TaskRow[];
  [AGENT_SURFACE_TOPIC]: AgentSurfacePush;
  [FOCUS_TOPIC]: FocusPushSelection;
  "config:settings": ConfigPush<"settings">;
  "config:cron": ConfigPush<"cron">;
  "config:themes": ConfigPush<"themes">;
  "config:ui": ConfigPush<"ui">;
};

export type KnownTopic = keyof TopicMap;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const TERM_INPUT_MAX = 1_000_000;

function isGridInt(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
}

export function parseTermClient(value: unknown): TermClientMessage | undefined {
  if (!isRecord(value) || typeof value.t !== "string") return undefined;
  if (value.t === "term.close") return { t: "term.close" };
  if (value.t === "term.input") {
    if (typeof value.data !== "string" || value.data.length > TERM_INPUT_MAX) return undefined;
    return { t: "term.input", data: value.data };
  }
  if (value.t === "term.open" || value.t === "term.resize") {
    if (!isGridInt(value.cols, 1000) || !isGridInt(value.rows, 400)) return undefined;
    return { t: value.t, cols: value.cols, rows: value.rows };
  }
  return undefined;
}

export function isTermClientTopic(value: unknown): boolean {
  return isRecord(value) && typeof value.t === "string" && value.t.startsWith("term.");
}

function isSurfaceTone(value: unknown): value is SurfaceTone {
  return SURFACE_TONES.some((tone) => tone === value);
}

export function hasOnly(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function parseRows(value: unknown): { label: string; value: string }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: { label: string; value: string }[] = [];
  for (const row of value) {
    if (!isRecord(row) || !hasOnly(row, ["label", "value"]) || typeof row.label !== "string" || typeof row.value !== "string") return undefined;
    rows.push({ label: row.label, value: row.value });
  }
  return rows;
}

function parseLeaf(value: Record<string, unknown>): SurfaceLeaf | undefined {
  if (value.kind === "text" || value.kind === "heading") {
    if (!hasOnly(value, ["kind", "text"]) || typeof value.text !== "string") return undefined;
    return { kind: value.kind, text: value.text };
  }
  if (value.kind === "fields") {
    if (!hasOnly(value, ["kind", "rows"])) return undefined;
    const rows = parseRows(value.rows);
    if (!rows) return undefined;
    return { kind: "fields", rows };
  }
  if (value.kind === "markdown") {
    if (!hasOnly(value, ["kind", "markdown"]) || typeof value.markdown !== "string") return undefined;
    return { kind: "markdown", markdown: value.markdown };
  }
  if (value.kind === "status") {
    if (!hasOnly(value, ["kind", "label", "tone", "detail"])) return undefined;
    if (typeof value.label !== "string" || !isSurfaceTone(value.tone)) return undefined;
    if (value.detail !== undefined && typeof value.detail !== "string") return undefined;
    return value.detail === undefined
      ? { kind: "status", label: value.label, tone: value.tone }
      : { kind: "status", label: value.label, tone: value.tone, detail: value.detail };
  }
  if (value.kind === "callout") {
    if (!hasOnly(value, ["kind", "tone", "title", "markdown"])) return undefined;
    if (!isSurfaceTone(value.tone) || typeof value.markdown !== "string") return undefined;
    if (value.title !== undefined && typeof value.title !== "string") return undefined;
    return value.title === undefined
      ? { kind: "callout", tone: value.tone, markdown: value.markdown }
      : { kind: "callout", tone: value.tone, title: value.title, markdown: value.markdown };
  }
  return undefined;
}

function parseBlock(value: unknown): SurfaceBlock | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind !== "section") return parseLeaf(value);
  if (!hasOnly(value, ["kind", "title", "blocks"])) return undefined;
  if (typeof value.title !== "string" || !Array.isArray(value.blocks)) return undefined;
  const blocks: SurfaceLeaf[] = [];
  for (const child of value.blocks) {
    if (!isRecord(child)) return undefined;
    const leaf = parseLeaf(child);
    if (!leaf) return undefined;
    blocks.push(leaf);
  }
  return { kind: "section", title: value.title, blocks };
}

export function parseAgentSurfacePush(data: unknown): AgentSurfacePush | undefined {
  if (!isRecord(data) || !Array.isArray(data.blocks) || !hasOnly(data, ["blocks"])) return undefined;
  const blocks: SurfaceBlock[] = [];
  for (const block of data.blocks) {
    const parsed = parseBlock(block);
    if (!parsed) return undefined;
    blocks.push(parsed);
  }
  return { blocks };
}
