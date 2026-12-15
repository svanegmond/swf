/** Wire protocol between the browser and the server. JSON text frames over one WebSocket at /ws. */
import type { BranchTree } from "./branches.ts";
import type { CollectionsPush } from "./collections.ts";
import type { CompactionPolicy, ConfigPush, CronJob } from "./config-types.ts";
import type { TeamState } from "./team.ts";
/** Why the server refused an RPC, when the client acts on it. */
export type RpcErrorCode = "extension-off";
type WireOp = readonly unknown[];
/** One block in a resolved user message the model can see. */
export type UserSubmitPart = {
    readonly type: "text";
    readonly text: string;
} | {
    readonly type: "image";
    readonly data: string;
    readonly mimeType: string;
};
/** Composer submit: text plus workspace attachment paths (bytes read on the server). */
export type ChatSubmitPayload = {
    readonly text: string;
    readonly attachments?: readonly string[];
};
/** WebSocket submit body before the server resolves it to durable user input. */
export type SubmitWireContent = string | ChatSubmitPayload | UserSubmitPart[];
export declare function isEmptySubmitWire(content: SubmitWireContent): boolean;
export declare function parseSubmitWireContent(value: unknown): SubmitWireContent | undefined;
export type ClientMessage = 
/** Start (or restart, after a drop) a watch of a conversation; `from` is ConversationTranscript.resume.from. */
{
    t: "watch";
    conv: number | "root";
    from?: number;
} | {
    t: "unwatch";
    conv: number;
}
/** `conv` defaults to the factory root. */
 | {
    t: "submit";
    content: SubmitWireContent;
    whenBusy?: "steer" | "followUp";
    conv?: number;
} | {
    t: "abort";
    conv?: number;
} | {
    t: "continue";
    conv?: number;
} | {
    t: "dismiss-failure";
    taskId: number;
    conv?: number;
} | {
    t: "rpc";
    id: number;
    method: string;
    params?: unknown;
};
/** Where a provider's credential came from: the egress router's grant, a stored OAuth login, or the SWF_INFERENCE_API_KEY direct key. */
type ProviderSource = "router" | "login" | "key";
/** One record per provider the factory serves. Shipped on WebSocket hello after reconnect and on factory_status RPC; inference mounts update without a client push. */
export type EnabledProvider = {
    readonly provider: string;
    readonly source: ProviderSource;
};
/**
 * Who a shell token's calls run as, on its connection's hello. `conv`: the seat whose rights apply; `handle`: that seat's
 * team handle, when it is Lead's or a member's own conversation; `via`: the helper conversation the calls act on, when the
 * token is a helper's (it never speaks for the seat).
 */
export type ShellCaller = {
    conv: number;
    handle?: string;
    via?: number;
};
export type ServerMessage = {
    t: "hello";
    rootId: number;
    bootedAt: number;
    providers: readonly EnabledProvider[];
    as?: ShellCaller;
}
/** The first ops of a watch are [["r", view]]; later ones patch it. Apply with chord's applyImmutable. */
 | {
    t: "ops";
    conv: number;
    ops: WireOp[];
} | {
    t: "rpc";
    id: number;
    ok: true;
    result: unknown;
} | {
    t: "rpc";
    id: number;
    ok: false;
    error: string;
    code?: RpcErrorCode;
}
/** Server-initiated state: pages, config domains, status. */
 | {
    t: "push";
    topic: string;
    data: unknown;
};
type PromptLayerKind = "base" | "agent" | "snippet" | "skills" | "extension" | "conversation" | "project";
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
export type AgentPromptLayers = {
    handle: string;
    layers: PromptLayer[];
};
/** A tool a request offers: its name, description and JSON-schema parameters, in characters. */
export type PromptToolSize = {
    name: string;
    descriptionChars: number;
    schemaChars: number;
};
/** What one request of this agent carries: prompt layers plus tool declarations, in characters and estimated tokens (chars over four). */
type PromptTotals = {
    layerChars: number;
    toolChars: number;
    chars: number;
    tokens: number;
};
export type AgentPromptInventory = {
    handle: string;
    layers: PromptLayerSummary[];
    tools?: PromptToolSize[];
    totals?: PromptTotals;
};
export type PromptLayerMutation = {
    handle: string;
    name: string;
    layer: PromptLayerSummary;
};
export type UnionSnippet = {
    name: string;
    source: "inline" | "file";
    text: string;
};
export type SnippetsList = {
    snippets: UnionSnippet[];
};
/** Create/update return only — not list or push wire. */
export type PageInfo = {
    path: string;
    title: string;
    excerpt: string;
    mtimeMs: number;
    size: number;
};
export type PageListEntry = {
    path: string;
    kind: "dir";
} | {
    path: string;
    kind: "page";
    mtimeMs: number;
    size: number;
};
export type PageIndexRow = {
    path: string;
    mtimeMs: number;
    size: number;
};
export type PageListSubtree = {
    entries: PageListEntry[];
    truncated?: boolean;
};
export type PageListIndex = {
    pages: PageIndexRow[];
    truncated?: boolean;
};
export type PagesIndexPush = {
    changed: string[];
    updates: PageIndexRow[];
};
/** A file or folder under the workspace root. `path` is relative, `/`-separated, and has no leading slash. */
export type WorkspaceEntry = {
    path: string;
    name: string;
} & ({
    kind: "dir";
} | {
    kind: "file";
    size: number;
});
export type WorkspaceList = {
    entries: WorkspaceEntry[];
    truncated?: boolean;
};
export type WorkspaceText = {
    path: string;
    content: string;
    mtimeMs: number;
    encoding: "utf8";
};
type WorkspaceBinary = {
    path: string;
    binary: true;
    mtimeMs: number;
    size: number;
};
export type WorkspaceRead = WorkspaceText | WorkspaceBinary;
/** One path from `git status --porcelain`. `status` is the two-character XY code. */
export type GitChange = {
    path: string;
    status: string;
};
/** Unified diff for one workspace path. `patch` is empty when git reports no difference. */
export type DiffText = {
    path: string;
    patch: string;
};
export declare const AGENT_SURFACE_VIEW_ID = "agent-surface";
export declare const AGENT_SURFACE_TOPIC = "agent-surface";
export declare const SURFACE_FILE_SUFFIX = ".surface.json";
export declare const FOCUS_TOPIC = "focus";
export declare const BRANCHES_TOPIC = "branches";
export type FocusPushSelection = {
    readonly kind: "view";
    readonly id: string;
} | {
    readonly kind: "file";
    readonly path: string;
};
/** A path relative to pages/ with no empty, `.`, `..`, or dot-prefixed segment. */
export declare function isPagesRelativePath(rel: string): boolean;
export declare function isSurfaceFilePath(path: string): boolean;
export declare function parseFocusPush(topic: string, data: unknown): FocusPushSelection | undefined;
export declare const SURFACE_INPUT_KINDS: readonly ["text", "heading", "fields", "markdown", "status", "callout", "section"];
export declare const SURFACE_TONES: readonly ["neutral", "accent", "success", "danger"];
export type SurfaceTone = (typeof SURFACE_TONES)[number];
export type SurfaceLeaf = {
    readonly kind: "text";
    readonly text: string;
} | {
    readonly kind: "heading";
    readonly text: string;
} | {
    readonly kind: "fields";
    readonly rows: readonly {
        readonly label: string;
        readonly value: string;
    }[];
} | {
    readonly kind: "markdown";
    readonly markdown: string;
} | {
    readonly kind: "status";
    readonly label: string;
    readonly tone: SurfaceTone;
    readonly detail?: string;
} | {
    readonly kind: "callout";
    readonly tone: SurfaceTone;
    readonly title?: string;
    readonly markdown: string;
};
type SurfaceSection = {
    readonly kind: "section";
    readonly title: string;
    readonly blocks: readonly SurfaceLeaf[];
};
export type SurfaceBlock = SurfaceLeaf | SurfaceSection;
export declare const SURFACE_KIND_HELP: {
    readonly text: "{kind:\"text\", text}";
    readonly heading: "{kind:\"heading\", text}";
    readonly fields: "{kind:\"fields\", rows:[{label, value}]}";
    readonly markdown: "{kind:\"markdown\", markdown}";
    readonly status: "{kind:\"status\", label, tone, detail?}";
    readonly callout: "{kind:\"callout\", tone, title?, markdown}";
    readonly section: "{kind:\"section\", title, blocks:[leaf]}";
};
export type AgentSurfacePush = {
    readonly blocks: readonly SurfaceBlock[];
};
type TaskRow = {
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
    model: {
        provider: string;
        modelId: string;
    } | null;
    tokens: number;
    contextWindow: number | null;
    percent: number | null;
    compaction: CompactionPolicy;
    compactions: number;
    compacting: boolean;
};
type HarnessExtensionInfo = {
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
    errors: {
        file: string;
        message: string;
    }[];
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
    /** IANA zone the scheduler evaluates cron and at in */
    timeZone?: string;
    jobs?: CronStatusJob[];
};
export type TopicMap = {
    pages: PagesIndexPush;
    [BRANCHES_TOPIC]: BranchTree;
    team: TeamState;
    tasks: TaskRow[];
    [AGENT_SURFACE_TOPIC]: AgentSurfacePush;
    collections: CollectionsPush;
    [FOCUS_TOPIC]: FocusPushSelection;
    "config:settings": ConfigPush<"settings">;
    "config:cron": ConfigPush<"cron">;
    "config:ui": ConfigPush<"ui">;
};
export type KnownTopic = keyof TopicMap;
export declare function isRecord(value: unknown): value is Record<string, unknown>;
export declare function hasOnly(value: Record<string, unknown>, allowed: readonly string[]): boolean;
export declare function parseBlock(value: unknown): SurfaceBlock | undefined;
export declare function parseAgentSurfacePush(data: unknown): AgentSurfacePush | undefined;
export {};
