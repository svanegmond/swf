import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  AgentPromptInventory,
  AgentPromptLayers,
  PromptLayer,
  PromptLayerMutation,
  PromptLayerSummary,
  SnippetsList,
} from "../shared/protocol.ts";
import type { Factory } from "./factory.ts";
import { factoryPromptLayers, unionSnippetsForFile, workspaceBase } from "./extensions/factory.ts";
import { atomicWrite } from "./fsutil.ts";
import { promptText, shippedPrompt } from "./prompt-text.ts";
import { SnippetsService } from "./snippets.ts";
import { agentPromptFile, roster, TeamAgents, type TeamAgent } from "./team.ts";

function layerSummary(layer: PromptLayer): PromptLayerSummary {
  return {
    name: layer.name,
    kind: layer.kind,
    sourcePath: layer.sourcePath,
    overridden: layer.overridden,
    editable: layer.editable,
    templateChars: layer.templateChars,
    renderedChars: layer.renderedChars,
  };
}

/** File-backed prompt operations shared by swf_prompts and prompts.* RPCs. */
export class PromptsService {
  readonly #factory: Factory;
  readonly #snippetsService: SnippetsService;

  constructor(factory: Factory, snippets: SnippetsService) {
    this.#factory = factory;
    this.#snippetsService = snippets;
  }

  #member(handle: string): TeamAgent {
    const member = roster(this.#factory.effective.settings).find((agent) => agent.handle === handle);
    if (!member) throw new Error(`no agent "${handle}" in the roster`);
    return member;
  }

  #snippets(): SnippetsService {
    return this.#snippetsService;
  }

  async list(handle = "lead", detail = false): Promise<AgentPromptLayers | AgentPromptInventory> {
    const factory = this.#factory;
    const member = this.#member(handle);
    const index = await factory.harness.snapshot(TeamAgents, context);
    const id = handle === "lead" ? ROOT_CONVERSATION_ID : index?.[handle];
    const conversation = id === undefined ? undefined : await factory.harness.conversation(id, context);
    if (!conversation) throw new Error(`agent "${handle}" has not been projected`);
    const agent = await conversation.agent(context);
    const layers: PromptLayer[] = [];
    for (const section of agent.sections) {
      if (section.key === "factory") {
        layers.push(...factoryPromptLayers(workspaceBase(factory.paths.workspace), factory.effective, factory.paths.promptFile, this.#snippets(), factory.paths.workspace, member));
        continue;
      }
      const text = await section.render({ conversationId: conversation.id, agent, env: undefined, shown: {}, read: factory.harness }, context);
      if (text === undefined) continue;
      const fileBacked = agent.extensions.some((extension) => extension.name === "team" && extension.sections?.includes(section));
      const override = join(factory.store.dir, "prompts", `${section.key}.md`);
      const rawTemplate = fileBacked ? promptText(section.key, factory.store.dir) : text;
      layers.push({
        name: section.key,
        kind: section.key === "conversation" && fileBacked ? "conversation" : "extension",
        sourcePath: fileBacked ? existsSync(override) ? override : new URL(`./prompt/${section.key}.md`, import.meta.url).pathname : null,
        overridden: fileBacked && existsSync(override),
        editable: fileBacked,
        renderedText: text,
        rawTemplate,
        templateChars: rawTemplate.length,
        renderedChars: text.length,
      });
    }
    const payload = { handle, layers: detail ? layers : layers.map(layerSummary) };
    return payload;
  }

  async set(handle: string, name: string, text: string): Promise<PromptLayerMutation> {
    if (typeof text !== "string") throw new Error("prompt text must be a string");
    const layer = await this.#editable(handle, name);
    const file = name === "system" ? layer.sourcePath! : join(this.#factory.store.dir, "prompts", `${name}.md`);
    atomicWrite(file, text);
    const updated = (await this.list(handle, true) as AgentPromptLayers).layers.find((row) => row.name === name);
    if (!updated) throw new Error(`prompt layer "${name}" missing after save`);
    return { handle, name, layer: layerSummary(updated) };
  }

  async reset(handle: string, name: string): Promise<PromptLayerMutation> {
    const layer = await this.#editable(handle, name);
    if (name === "system") {
      const text = handle === "lead" ? readFileSync(new URL("../templates/default/SYSTEM_PROMPT.md", import.meta.url), "utf8") : shippedPrompt("member");
      atomicWrite(layer.sourcePath!, text);
    } else {
      rmSync(join(this.#factory.store.dir, "prompts", `${name}.md`), { force: true });
    }
    const updated = (await this.list(handle, true) as AgentPromptLayers).layers.find((row) => row.name === name);
    if (!updated) throw new Error(`prompt layer "${name}" missing after reset`);
    return { handle, name, layer: layerSummary(updated) };
  }

  listSnippets(handle = "lead"): SnippetsList {
    const member = this.#member(handle);
    const agent = handle === "lead" ? undefined : member;
    const promptFile = agentPromptFile(agent, this.#factory.effective.store, this.#factory.paths.promptFile);
    return { snippets: unionSnippetsForFile(promptFile, this.#snippets()) };
  }

  async #editable(handle: string, name: string): Promise<PromptLayer> {
    const layer = (await this.list(handle, true) as AgentPromptLayers).layers.find((row) => row.name === name);
    if (!layer?.editable) throw new Error(`prompt layer "${name}" is absent or read-only for ${handle}`);
    return layer;
  }
}