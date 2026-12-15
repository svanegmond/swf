import { configure, type AgentChange, type ConversationId, type Extension, type ModelRef, type RegistrySnapshot, type ToolRegistration, type Tx } from "@earendil-works/pi-durable";
import { findPreset, resolveSeat, type ModelConfig, type ResolvedSeat } from "../shared/model-config.ts";
import { effortToThinking, type ThinkingLevel } from "../shared/reasoning-effort.ts";
import type { ConfigStore, Settings } from "./config.ts";
import { DEFAULT_UI } from "./config-schema.ts";
import { parseModelRef } from "./models.ts";
import { roster, type TeamAgent } from "./team.ts";
import { namedTools } from "./tool-offer.ts";

/** A child runs these extensions' prompts and tasks but none of their tools: it cannot delegate, schedule or change the factory. */
const NO_TOOLS_FOR_CHILDREN = ["factory", "cron", "subagent", "team"];

type AgentConfig = {
  model: ModelRef;
  thinkingLevel: ThinkingLevel;
  maxTurns: number | null;
  cwd: string | null;
  extensions: Extension[];
  tools: { remove: readonly ToolRegistration[] };
  modelTools: { add: readonly ToolRegistration[] };
};

/**
 * The settings every agent is projected from: Lead, roster members, children and the prompt. One snapshot, replaced only
 * after the settings watcher applies a candidate, so a rejected edit leaves the last good snapshot in use.
 */
export class EffectiveSettings {
  readonly store: ConfigStore;
  #settings!: Settings;

  constructor(store: ConfigStore, candidate?: Settings) {
    this.store = store;
    this.#settings = candidate ?? store.settings();
    if (candidate === undefined) this.store.setMembers(Object.keys(this.#settings.team.members));
  }

  get settings(): Settings {
    return this.#settings;
  }

  /** Project a candidate without exposing it to readers. */
  candidate(): EffectiveSettings {
    return new EffectiveSettings(this.store, this.store.settings());
  }

  publish(candidate: EffectiveSettings): void {
    this.#settings = candidate.settings;
    this.store.setMembers(Object.keys(candidate.settings.team.members));
  }

  /** Whether the installed extension runs for the factory's agents. */
  extensionOn(name: string): boolean {
    const { extensions } = this.#settings;
    if (name === "factory") return true;
    return extensions[name] !== false;
  }

  /** What a seat (`lead` or a member handle) runs on and what its helpers run on: the one resolution of seat model fields. */
  seat(handle: string): ResolvedSeat {
    const { models, team } = this.#settings;
    return resolveSeat(models, handle === "lead" ? team.lead : team.members[handle]);
  }

  /** Lead's, or a roster member's, model, extensions, cwd and turn limit; every seat gets the same tools. */
  agent(handle: string, registry: RegistrySnapshot): AgentConfig {
    const { preset, reasoningEffort } = this.seat(handle);
    return {
      ...this.#config({ ref: preset.ref, reasoningEffort }, registry.installed().filter((extension) => this.extensionOn(extension.name))),
      tools: { remove: namedTools(registry, this.#settings.tools.remove) },
      modelTools: { add: [] },
      maxTurns: this.#settings.maxTurns ?? null,
    };
  }

  /**
   * A helper of `seat`: the named preset, else the seat's helpers preset; Lead's extension switches; the tools of those
   * extensions except factory, cron, subagent and team. Tools are stored as a list of names, so a tool added to the
   * factory later does not reach a child that already exists.
   */
  child(registry: RegistrySnapshot, instructions: string, seat: string, preset?: string, keep: readonly string[] = []): AgentChange {
    const config = preset === undefined ? this.seat(seat).helpers : findPreset(this.#settings.models, preset);
    const extensions = registry.installed().filter((extension) => this.extensionOn(extension.name));
    const keepSet = new Set(keep);
    const remove = NO_TOOLS_FOR_CHILDREN.flatMap((name) => registry.extension(name)?.tools ?? []).filter((tool) => !keepSet.has(tool.name));
    return { ...this.#config(config, extensions), tools: { remove }, modelTools: { add: namedTools(registry, keep) }, instructions };
  }

  configureChild(
    tx: Tx,
    conversationId: ConversationId,
    registry: RegistrySnapshot,
    instructions: string,
    seat: string,
    preset?: string,
    keep: readonly string[] = [],
  ): Promise<void> {
    return configure(tx, conversationId, this.child(registry, instructions, seat, preset, keep));
  }

  /** Which snippets are switched off, and the working directory project facts are read from. */
  prompt(): { toggles: Record<string, boolean>; cwd: string | undefined } {
    return { toggles: this.#settings.snippets, cwd: this.#settings.cwd };
  }

  /** The factory's display name for prompts. ui.json is display config the browser edits: a file that fails validation must not stop a prompt being built. */
  #factoryTitle(): string {
    try {
      return this.store.ui().title;
    } catch {
      return DEFAULT_UI.title;
    }
  }

  /** The variables an agent's system prompt is filled with. */
  agentVars(agent: TeamAgent): Record<string, string> {
    return {
      ...agent,
      factory: this.#factoryTitle(),
      operator: this.#settings.team.operator ?? "Operator",
      names: roster(this.#settings).map((entry) => `\`${entry.handle}\` ${entry.name}`).join(", "),
      roster: roster(this.#settings).map((entry) => `- \`${entry.handle}\`: ${entry.role.replace(/[.\s]+$/, "")}.${entry.handle === agent.handle ? " This is you." : ""}`).join("\n"),
    };
  }

  #config(config: ModelConfig, extensions: Extension[]): Omit<AgentConfig, "maxTurns" | "tools" | "modelTools"> {
    return { model: parseModelRef(config.ref), thinkingLevel: effortToThinking(config.reasoningEffort), cwd: this.#settings.cwd ?? null, extensions };
  }
}
