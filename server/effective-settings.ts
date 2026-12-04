import { configure, type AgentChange, type ConversationId, type Extension, type ModelRef, type RegistrySnapshot, type Tx } from "@earendil-works/pi-durable";
import { effortToThinking, type ThinkingLevel } from "../shared/reasoning-effort.ts";
import type { ConfigStore, Settings } from "./config.ts";
import type { EnabledProvider } from "../shared/protocol.ts";
import { parseModelRef } from "./models.ts";
import { roster, type TeamAgent } from "./team.ts";

/** A child runs these extensions' prompts and tasks but none of their tools: it cannot delegate, schedule or change the factory. */
const NO_TOOLS_FOR_CHILDREN = ["factory", "cron", "subagent", "team"];

export type AgentConfig = {
  model: ModelRef;
  thinkingLevel: ThinkingLevel;
  maxTurns: number;
  cwd: string | null;
  extensions: Extension[];
};

/**
 * The settings every agent is projected from: Lead, roster members, children and the prompt. One snapshot, replaced only
 * after the settings watcher applies a candidate, so a rejected edit leaves the last good snapshot in use.
 */
export class EffectiveSettings {
  readonly store: ConfigStore;
  #settings!: Settings;

  constructor(store: ConfigStore, _enabled: readonly EnabledProvider[] = [], candidate?: Settings) {
    this.store = store;
    this.#settings = candidate ?? store.settings();
    if (candidate === undefined) this.store.setMembers(Object.keys(this.#settings.team.members));
  }

  get settings(): Settings {
    return this.#settings;
  }

  /** Project a candidate without exposing it to readers. */
  candidate(): EffectiveSettings {
    return new EffectiveSettings(this.store, [], this.store.settings());
  }

  publish(candidate: EffectiveSettings): void {
    this.#settings = candidate.settings;
    this.store.setMembers(Object.keys(candidate.settings.team.members));
  }

  /** Whether the installed extension runs for the factory's agents. */
  extensionOn(name: string): boolean {
    const { extensions, team } = this.#settings;
    if (name === "factory") return true;
    if (name === "team") return Object.keys(team.members).length > 0;
    return extensions[name] !== false;
  }

  /** Lead's, or a roster member's, model, extensions, cwd and turn limit. */
  agent(handle: string, registry: RegistrySnapshot): AgentConfig {
    const preset = this.#settings.team.members[handle]?.preset;
    return {
      ...this.#config(preset === undefined ? this.#settings.models.active : this.#preset(preset), registry.installed().filter((extension) => this.extensionOn(extension.name))),
      maxTurns: this.#settings.maxTurns,
    };
  }

  /**
   * A child's agent: the named preset, else `models.subagent`, else Lead's model; Lead's extension switches; the tools
   * of those extensions except factory, cron, subagent and team. Tools are stored as a list of names, so a tool added
   * to the factory later does not reach a child that already exists.
   */
  child(registry: RegistrySnapshot, instructions: string, preset?: string, keep: readonly string[] = []): AgentChange {
    const slug = preset ?? this.#settings.models.subagent;
    const config = slug === undefined ? this.#settings.models.active : this.#preset(slug);
    const extensions = registry.installed().filter((extension) => this.extensionOn(extension.name));
    const keepSet = new Set(keep);
    const remove = NO_TOOLS_FOR_CHILDREN.flatMap((name) => registry.extension(name)?.tools ?? []).filter((tool) => !keepSet.has(tool.name));
    return { ...this.#config(config, extensions), tools: { remove }, instructions };
  }

  configureChild(
    tx: Tx,
    conversationId: ConversationId,
    registry: RegistrySnapshot,
    instructions: string,
    preset?: string,
    keep: readonly string[] = [],
  ): Promise<void> {
    return configure(tx, conversationId, this.child(registry, instructions, preset, keep));
  }

  /** Which snippets are switched off, and the working directory project facts are read from. */
  prompt(): { toggles: Record<string, boolean>; cwd: string | undefined } {
    return { toggles: this.#settings.snippets, cwd: this.#settings.cwd };
  }

  /** The variables an agent's system prompt is filled with. */
  agentVars(agent: TeamAgent): Record<string, string> {
    return {
      ...agent,
      factory: this.store.ui().title,
      operator: this.#settings.team.operator ?? "Operator",
      names: roster(this.#settings).map((entry) => `\`${entry.handle}\` ${entry.name}`).join(", "),
      roster: roster(this.#settings).map((entry) => `- \`${entry.handle}\`: ${entry.role}.${entry.handle === agent.handle ? " This is you." : ""}`).join("\n"),
    };
  }

  #preset(slug: string): Settings["models"]["active"] {
    const found = this.#settings.models.presets.find((entry) => entry.slug === slug);
    if (!found) {
      const known = this.#settings.models.presets.map((entry) => entry.slug);
      throw new Error(`no preset "${slug}"; presets: ${known.join(", ") || "none (omit preset to use the root's model)"}`);
    }
    return found.config;
  }

  #config(config: Settings["models"]["active"], extensions: Extension[]): Omit<AgentConfig, "maxTurns"> {
    return { model: parseModelRef(config.ref), thinkingLevel: effortToThinking(config.reasoningEffort), cwd: this.#settings.cwd ?? null, extensions };
  }
}
