import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import {
  AgentDoc,
  defineDoc,
  LiveDoc,
  type ConversationId,
  type Cursor,
  type EntryId,
  type Harness,
  type Tx,
} from "@earendil-works/pi-durable";
import {
  BRANCH_SEND_KIND,
  type BranchArgs,
  type BranchResult,
  type RewriteResult,
  type BranchNode,
  type BranchTree,
  type RootNode,
  type SendArgs,
  type SendReceipt,
} from "../shared/branches.ts";
import type { SubmitWireContent } from "../shared/protocol.ts";
import { humanInput } from "./chat-submit.ts";
import { textOf } from "./message-text.ts";
import { AgentRoots, agentRootOf, archiveAgentRoot, resolveSpawnEntry, ensureAgentRootsDoc, watchAgentRoots } from "./agent-roots.ts";
import type { EffectiveSettings } from "./effective-settings.ts";
import type { InputCaptures } from "./input-captures.ts";
import { TeamAgents } from "./team.ts";
import type { WorkspaceService } from "./workspace.ts";

type BranchFacts = Readonly<{
  kind: BranchArgs["kind"];
  anchor: EntryId;
  /** The submission in this conversation that opened it; absent for a replaced mainline, which has `prompt` instead. */
  requestId?: string;
  /** For a mainline a rewrite replaced: the prompt entry in this conversation that the rewrite dropped. */
  prompt?: EntryId;
  source: ConversationId;
  archived?: boolean;
}>;

/** swf facts per branch conversation, keyed by conversation id. Session scope: forks do not copy it and resets leave it. */
export const Branches = defineDoc<Record<string, BranchFacts>>({
  kind: "swf.branches",
  version: 1,
  scope: "session",
  initial: () => ({}),
  checkpointWhen: () => true,
});

const LABEL_MAX = 42;
const ownerless = { ownership: { kind: "ownerless" } } as const;

function labelFrom(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length === 0) return "untitled";
  if (flat.length <= LABEL_MAX) return flat;
  return `${flat.slice(0, LABEL_MAX - 3)}...`;
}

type BranchRow = Readonly<{
  id: ConversationId;
  kind: BranchFacts["kind"];
  anchor: number;
  source: ConversationId;
  prompt: EntryId;
  label: string;
  anchorLabel: string;
  archived?: boolean;
  latestEntryId?: EntryId;
}>;

async function latestEntryOf(tx: Tx, id: ConversationId): Promise<{ latestEntryId: EntryId } | Record<string, never>> {
  const { items: [newest] } = await tx.scanEntries({ conversationId: id, order: "descending" }, 1);
  return newest === undefined ? {} : { latestEntryId: newest.id };
}

async function newestUserTurn(tx: Tx, source: ConversationId): Promise<EntryId | undefined> {
  let cursor: Cursor | undefined;
  for (;;) {
    const page = await tx.scanEntries({ conversationId: source, order: "descending" }, 100, cursor);
    const user = page.items.find((entry) => entry.kind === "pi.user");
    if (user) return user.id;
    if (page.next === undefined) return undefined;
    cursor = page.next;
  }
}

async function forkPoint(tx: Tx, source: ConversationId, args: BranchArgs): Promise<{ anchor: EntryId; cutoff?: EntryId }> {
  if (args.kind === "aside") {
    const { run } = await tx.doc(LiveDoc, source);
    if (run === undefined) throw new Error("no live run");
    const anchor = run.first ?? await newestUserTurn(tx, source);
    if (anchor === undefined) throw new Error("no user turn");
    return { anchor, cutoff: anchor };
  }
  const { items: [entry, prior] } = await tx.scanEntries({ conversationId: source, maxEntryId: args.prompt as EntryId, order: "descending" }, 2);
  if (entry?.id !== args.prompt) throw new Error(`entry ${args.prompt} is not in conversation ${source}`);
  if (entry.kind !== "pi.user") throw new Error(`entry ${args.prompt} is not a user prompt`);
  return { anchor: entry.id, cutoff: prior?.id };
}

export class BranchService {
  readonly #harness: Harness;
  readonly #effective: EffectiveSettings;
  readonly #workspace: WorkspaceService;
  readonly #captures: InputCaptures;

  constructor(harness: Harness, effective: EffectiveSettings, workspace: WorkspaceService, captures: InputCaptures) {
    this.#harness = harness;
    this.#effective = effective;
    this.#workspace = workspace;
    this.#captures = captures;
  }

  async branch(args: BranchArgs, source: ConversationId): Promise<BranchResult> {
    const content = await humanInput(this.#workspace, this.#captures, this.#effective.settings.skillsDir, args.content);
    const { id, facts } = await this.#harness.commit(async (tx) => {
      const record = await tx.conversation(source);
      if (record === undefined) throw new Error(`no conversation ${source}`);
      if (record.owner !== undefined && (await agentRootOf(tx, source)) === undefined) {
        throw new Error("cannot branch a task-owned conversation");
      }
      const { anchor, cutoff } = await forkPoint(tx, source, args);
      const agent = cutoff === undefined ? copyJson(await tx.doc(AgentDoc, source)) : undefined;
      const target = cutoff === undefined ? await tx.createConversation(ownerless) : await tx.forkConversation(source, cutoff, ownerless);
      if (agent !== undefined) Object.assign(await tx.doc(AgentDoc, target.id), agent);
      const facts: Omit<BranchFacts, "requestId"> = { kind: args.kind, anchor, source };
      return { id: target.id, facts };
    }, BACKGROUND_CONTEXT);

    // Opening submit must use a Conversation handle from outside this commit; handle.admit(tx) must precede
    // table writes (pi-durable ReadAfterWrite). Fork/create and submit cannot share one Harness.commit.
    const target = await this.#harness.conversation(id, BACKGROUND_CONTEXT);
    if (target === undefined) throw new Error(`no branch target ${id}`);
    const requestId = `branch:${id}`;
    await this.#harness.commit(async (tx) => {
      await target.admit(tx, { type: "input", content, requestId });
      (await tx.doc(Branches))[id] = { ...facts, requestId };
    }, BACKGROUND_CONTEXT);
    return { conv: id };
  }

  /**
   * Rewind a seat's mainline to just before one of its user prompts and continue with `content` there. pi-durable
   * conversations are append-only, so this forks the mainline before the prompt, points the seat (`TeamAgents`) at the
   * fork, and keeps the old conversation, tail and all, as an archived edit branch of the new one. A conversation id
   * the seat held before (rooms, inboxes, helpers) still resolves to the seat through that branch.
   * `swapped` runs after the seat points at the new conversation and before the replacement is admitted: the run starts
   * with the seat's current config and, for Lead, the new root.
   */
  async rewrite(args: { conv: ConversationId; prompt: number; content: SubmitWireContent }, swapped: (result: RewriteResult) => Promise<void>): Promise<RewriteResult> {
    const { conv: old } = args;
    const edit: BranchArgs = { kind: "edit", prompt: args.prompt, content: args.content };
    const content = await humanInput(this.#workspace, this.#captures, this.#effective.settings.skillsDir, args.content);
    const seatOf = async (tx: Tx): Promise<string> => {
      const handle = Object.entries(await tx.doc(TeamAgents)).find(([, id]) => id === old)?.[0];
      if (handle === undefined) throw new Error(`conversation ${old} is not a seat's current mainline`);
      return handle;
    };
    // Check before stopping anything: a bad prompt id must not cost the seat its run.
    await this.#harness.commit(async (tx) => {
      await seatOf(tx);
      await forkPoint(tx, old, edit);
    }, BACKGROUND_CONTEXT);
    const source = await this.#harness.conversation(old, BACKGROUND_CONTEXT);
    if (source === undefined) throw new Error(`no conversation ${old}`);
    // Stop the run and withdraw the queue: the old conversation must not keep answering as the seat.
    await source.abort(BACKGROUND_CONTEXT);

    const { id, handle } = await this.#harness.commit(async (tx) => {
      const handle = await seatOf(tx);
      const { anchor, cutoff } = await forkPoint(tx, old, edit);
      const agent = cutoff === undefined ? copyJson(await tx.doc(AgentDoc, old)) : undefined;
      const target = cutoff === undefined ? await tx.createConversation(ownerless) : await tx.forkConversation(old, cutoff, ownerless);
      if (agent !== undefined) Object.assign(await tx.doc(AgentDoc, target.id), agent);
      (await tx.doc(TeamAgents))[handle] = target.id;
      // anchor is provisional: the replacing prompt does not exist until the admit below, which then corrects it
      (await tx.doc(Branches))[old] = { kind: "edit", anchor, prompt: anchor, source: target.id, archived: true };
      return { id: target.id, handle };
    }, BACKGROUND_CONTEXT);

    // admit needs a handle from outside the commit that created the conversation (see branch())
    const target = await this.#harness.conversation(id, BACKGROUND_CONTEXT);
    if (target === undefined) throw new Error(`no rewrite target ${id}`);
    await swapped({ conv: id, previous: old, handle });
    const requestId = `rewrite:${id}`;
    await this.#harness.commit((tx) => target.admit(tx, { type: "input", content, requestId }), BACKGROUND_CONTEXT);
    await this.#harness.commit(async (tx) => {
      const submission = await tx.submissionByRequest(id, requestId);
      if (submission?.entry === undefined) throw new Error(`rewrite prompt for conversation ${id} was not admitted`);
      const branches = await tx.doc(Branches);
      branches[old] = { ...branches[old]!, anchor: submission.entry };
    }, BACKGROUND_CONTEXT);
    return { conv: id, previous: old, handle };
  }

  async send({ conv, nonce, answer, note }: SendArgs & { conv: ConversationId; nonce: string }): Promise<SendReceipt> {
    const sourceId = await this.#harness.commit(async (tx) => {
      const facts = (await tx.doc(Branches))[conv];
      if (facts === undefined) throw new Error(`conversation ${conv} is not a branch`);
      return facts.source;
    }, BACKGROUND_CONTEXT);
    const source = await this.#harness.conversation(sourceId, BACKGROUND_CONTEXT);
    if (source === undefined) throw new Error(`no conversation ${sourceId}`);
    const trimmed = note?.trim();
    const content = this.#captures.redact(trimmed ? `**Note:** ${trimmed}\n\n${answer}` : answer);
    const id = await this.#harness.commit((tx) => source.admit(tx, {
      type: "input",
      content,
      requestId: `branch-send:${conv}:${nonce}`,
      whenBusy: "followUp",
      entry: { kind: BRANCH_SEND_KIND, data: { branch: conv } },
    }), BACKGROUND_CONTEXT);
    const submission = await (await this.#harness.submission(id, BACKGROUND_CONTEXT))!.status(BACKGROUND_CONTEXT);
    return {
      source: submission.conversationId,
      submission: submission.id,
      state: submission.status === "queued" ? "queued" : submission.entry === undefined ? "withdrawn" : "delivered",
    };
  }

  promptVars(id: ConversationId, context: Context): Promise<Record<string, string> | undefined> {
    return this.#harness.commit(async (tx) => {
      const facts = (await tx.doc(Branches))[id];
      if (facts === undefined) return undefined;
      const { kind, anchor, source } = facts;
      const asideNote = kind === "aside"
        ? ` Conversation ${source} is still handling the last request before your side question; do not carry it out. Answer only the side question.`
        : "";
      return { kind, source: String(source), anchor: String(anchor), asideNote };
    }, context);
  }

  async archive(conv: ConversationId, archived = true): Promise<{ ok: true; conv: ConversationId; archived: boolean }> {
    await this.#harness.commit(async (tx) => {
      const branches = await tx.doc(Branches);
      const branch = branches[conv];
      if (branch !== undefined) {
        const { archived: _, ...rest } = branch;
        branches[conv] = archived ? { ...rest, archived: true } : rest;
        return;
      }
      if (await archiveAgentRoot(tx, conv, archived)) return;
      throw new Error(`conversation ${conv} is not a branch or helper root`);
    }, BACKGROUND_CONTEXT);
    return { ok: true, conv, archived };
  }

  async tree(showArchived = false): Promise<BranchTree> {
    const teamIndex = (await this.#harness.snapshot(TeamAgents, BACKGROUND_CONTEXT)) ?? {};
    return this.#harness.commit(async (tx) => {
      let hasArchived = false;
      const rows: BranchRow[] = [];
      for (const [key, facts] of Object.entries(await tx.doc(Branches))) {
        const id = Number(key) as ConversationId;
        const submission = facts.requestId === undefined ? undefined : await tx.submissionByRequest(id, facts.requestId);
        const promptId = facts.prompt ?? submission?.entry;
        const prompt = promptId === undefined ? undefined : await tx.entry(promptId);
        if (prompt === undefined) continue;
        if (facts.archived) {
          hasArchived = true;
          if (!showArchived) continue;
        }
        const anchor = await tx.entry(facts.anchor);
        rows.push({
          id,
          kind: facts.kind,
          anchor: facts.anchor,
          source: facts.source,
          prompt: prompt.id,
          label: labelFrom(textOf(prompt.model?.[0])),
          anchorLabel: anchor === undefined ? "untitled" : labelFrom(textOf(anchor.model?.[0])),
          ...(facts.archived ? { archived: true } : {}),
          ...(await latestEntryOf(tx, id)),
        });
      }
      const bySource = new Map<number, BranchRow[]>();
      for (const row of rows) {
        const siblings = bySource.get(row.source);
        if (siblings === undefined) bySource.set(row.source, [row]);
        else siblings.push(row);
      }
      const childrenOf = (id: number): BranchNode[] =>
        [...(bySource.get(id) ?? [])]
          .sort((left, right) => left.id - right.id)
          .map((row) => ({
            conversationId: row.id,
            kind: row.kind,
            anchor: row.anchor,
            source: id,
            prompt: row.prompt,
            label: row.label,
            anchorLabel: row.anchorLabel,
            children: childrenOf(row.id),
            ...(row.archived ? { archived: true } : {}),
            ...(row.latestEntryId === undefined ? {} : { latestEntryId: row.latestEntryId }),
          }));
      const memberRoots: RootNode[] = [];
      for (const [handle, member] of Object.entries(this.#effective.settings.team.members)) {
        const id = teamIndex[handle];
        if (id === undefined) continue;
        memberRoots.push({
          conversationId: id,
          kind: "root",
          label: member.name,
          handle,
          children: childrenOf(id),
          ...(await latestEntryOf(tx, id)),
        });
      }
      const agentRoots: RootNode[] = [];
      for (const [key, row] of Object.entries(await tx.doc(AgentRoots))) {
        if (row.archived) {
          hasArchived = true;
          if (!showArchived) continue;
        }
        const id = Number(key) as ConversationId;
        const spawnEntryId = await resolveSpawnEntry(tx, row);
        agentRoots.push({
          conversationId: id,
          kind: "root",
          label: row.label,
          children: childrenOf(id),
          spawnParentId: row.spawnLeadId,
          ...(spawnEntryId !== 0 ? { spawnEntryId } : {}),
          ...(row.spawnAnchorLabel === undefined ? {} : { spawnAnchorLabel: row.spawnAnchorLabel }),
          ...(row.archived ? { archived: true } : {}),
          ...(await latestEntryOf(tx, id)),
        });
      }
      agentRoots.sort((left, right) => left.conversationId - right.conversationId);
      const leadId = teamIndex.lead!;
      const lead: RootNode = {
        conversationId: leadId,
        kind: "root",
        label: "Lead",
        handle: "lead",
        children: childrenOf(leadId),
        ...(await latestEntryOf(tx, leadId)),
      };
      const branchIds: ConversationId[] = rows.map((row) => row.id as ConversationId);
      const rootIds: ConversationId[] = [
        leadId,
        ...memberRoots.map((root) => root.conversationId as ConversationId),
        ...agentRoots.map((root) => root.conversationId as ConversationId),
        ...branchIds,
      ];
      const inTree = new Set<ConversationId>(rootIds);
      const otherRoots: RootNode[] = [];
      for (const id of [...new Set(rows.map((row) => row.source as ConversationId))].filter((id) => !inTree.has(id)).sort((left, right) => left - right)) {
        otherRoots.push({
          conversationId: id,
          kind: "root",
          label: Object.keys(teamIndex).find((handle) => teamIndex[handle] === id) ?? `Conversation ${id}`,
          children: childrenOf(id),
          ...(await latestEntryOf(tx, id)),
        });
      }
      return {
        roots: [lead, ...memberRoots, ...agentRoots, ...otherRoots],
        ...(hasArchived ? { hasArchived: true } : {}),
      };
    }, BACKGROUND_CONTEXT);
  }

  /** Starts the facts document and returns its durable watch. */
  async watch() {
    await this.#harness.commit(async (tx) => {
      await tx.doc(Branches);
      await tx.doc(AgentRoots);
    }, BACKGROUND_CONTEXT);
    const feed = await this.#harness.watchDoc(Branches, BACKGROUND_CONTEXT);
    if (feed === undefined) throw new Error("swf.branches was not initialized");
    return feed;
  }

  async watchAgentRoots() {
    await ensureAgentRootsDoc(this.#harness);
    return watchAgentRoots(this.#harness);
  }
}
