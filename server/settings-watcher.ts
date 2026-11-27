import type { Context } from "@earendil-works/chord";
import { configure, type Conversation, type ConversationId, type Harness, type RegistryReader } from "@earendil-works/pi-durable";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cronProblem } from "./config.ts";
import type { EffectiveSettings } from "./effective-settings.ts";
import { atomicWrite } from "./fsutil.ts";
import { shippedPrompt } from "./prompt-text.ts";
import type { Rooms } from "./rooms.ts";
import { roster, TeamAgents } from "./team.ts";

/** The single configure authority for Lead and roster members; it also keeps the Team room in step with the roster. */
export class SettingsWatcher {
  #applied = new Map<ConversationId, string>();
  #chain: Promise<void> = Promise.resolve();
  lastError: string | undefined;

  readonly effective: EffectiveSettings;
  readonly root: Conversation;
  readonly harness: Harness;
  readonly registry: RegistryReader;
  readonly rooms: Rooms;
  readonly context: Context;

  constructor(effective: EffectiveSettings, root: Conversation, harness: Harness, registry: RegistryReader, rooms: Rooms, context: Context) {
    this.effective = effective;
    this.root = root;
    this.harness = harness;
    this.registry = registry;
    this.rooms = rooms;
    this.context = context;
  }

  async start(): Promise<void> {
    await this.apply();
    this.effective.store.on("change", (domain) => {
      if (domain === "settings") void this.apply();
    });
  }

  /** Serialized so a file edit and a config RPC cannot create the same member twice. */
  apply(): Promise<void> {
    this.#chain = this.#chain.then(() => this.#applyOnce());
    return this.#chain;
  }

  async #applyOnce(): Promise<void> {
    try {
      const candidate = this.effective.candidate();
      const { settings } = candidate;
      const cronIssue = cronProblem(this.effective.store.cron(), Object.keys(settings.team.members));
      if (cronIssue) throw new Error(cronIssue);
      const snapshot = this.registry.snapshot();
      const agents = roster(settings).map((agent) => ({ ...agent, config: candidate.agent(agent.handle, snapshot) }));
      const applied = await this.harness.commit(async (tx) => {
        const changes = new Map<ConversationId, string>();
        const index = Object.keys(settings.team.members).length === 0 ? undefined : await tx.doc(TeamAgents);
        for (const agent of agents) {
          const id = index?.[agent.handle];
          if (settings.team.members[agent.handle] !== undefined && id !== undefined && !await tx.conversation(id)) {
            throw new Error(`no conversation for member ${agent.handle} (${id})`);
          }
        }
        for (const agent of agents) {
          let id = this.root.id;
          if (settings.team.members[agent.handle] !== undefined) {
            if (index![agent.handle] === undefined) {
              const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
              index![agent.handle] = created.id;
            }
            id = index![agent.handle]!;
          }
          const { config } = agent;
          const key = JSON.stringify({ ...config, extensions: config.extensions.map((extension) => extension.name) });
          if (key === this.#applied.get(id)) continue;
          await configure(tx, id, config);
          changes.set(id, key);
        }
        await this.rooms.syncTeamRoom(tx, settings);
        return changes;
      }, this.context);
      for (const agent of agents) {
        if (settings.team.members[agent.handle] === undefined) continue;
        const file = join(this.effective.store.dir, "agents", agent.handle, "SYSTEM_PROMPT.md");
        if (!existsSync(file)) atomicWrite(file, shippedPrompt("member"));
      }
      for (const [id, key] of applied) this.#applied.set(id, key);
      this.effective.publish(candidate);
      this.lastError = undefined;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      console.error(`[settings] not applied: ${this.lastError}`);
    }
  }
}
