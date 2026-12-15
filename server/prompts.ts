import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  AgentPromptInventory,
  AgentPromptLayers,
  PromptLayer,
  PromptToolSize,
  PromptLayerMutation,
  PromptLayerSummary,
  SnippetsList,
} from "../shared/protocol.ts";
import type { Factory } from "./factory.ts";
import { factoryPromptLayers, hasTeam, unionSnippetsForFile, workspaceBase } from "./extensions/factory.ts";
import { atomicWrite } from "./fsutil.ts";
import { promptPath, promptText } from "./prompt-text.ts";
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

  async list(handle = "lead", detail = false, sizes = false): Promise<AgentPromptLayers | AgentPromptInventory> {
    const factory = this.#factory;
    const member = this.#member(handle);
    const index = await factory.harness.snapshot(TeamAgents, context);
    const id = index?.[handle];
    const conversation = id === undefined ? undefined : await factory.harness.conversation(id, context);
    if (!conversation) throw new Error(`agent "${handle}" has not been projected`);
    const agent = await conversation.agent(context);
    const layers: PromptLayer[] = [];
    for (const section of agent.sections) {
      if (section.key === "factory") {
        layers.push(...factoryPromptLayers(workspaceBase(factory.paths.workspace, hasTeam(factory.effective.settings)), factory.effective, factory.paths.promptFile, this.#snippets(), factory.paths.workspace, member));
        continue;
      }
      const text = await section.render({ conversationId: conversation.id, agent, env: undefined, shown: {}, read: factory.harness }, context);
      if (text === undefined) continue;
      const fileBacked = section.key === "review-task" || agent.extensions.some((extension) => extension.name === "team" && extension.sections?.includes(section));
      const override = join(factory.store.dir, "prompts", `${section.key}.md`);
      const rawTemplate = fileBacked ? promptText(section.key, factory.store.dir) : text;
      layers.push({
        name: section.key,
        kind: section.key === "conversation" && fileBacked ? "conversation" : "extension",
        sourcePath: fileBacked ? promptPath(section.key, factory.store.dir) : null,
        overridden: fileBacked && existsSync(override),
        editable: fileBacked,
        renderedText: text,
        rawTemplate,
        templateChars: rawTemplate.length,
        renderedChars: text.length,
      });
    }
    if (detail) return { handle, layers };
    if (!sizes) return { handle, layers: layers.map(layerSummary) };
    // A request carries each non-empty layer (joined by a blank line) and every offered tool's declaration.
    const tools: PromptToolSize[] = agent.tools
      .map((tool) => ({ name: tool.name, descriptionChars: tool.description.length, schemaChars: JSON.stringify(tool.parameters).length }))
      .sort((a, b) => b.descriptionChars + b.schemaChars - (a.descriptionChars + a.schemaChars));
    const layerChars = layers.reduce((sum, layer) => sum + layer.renderedChars, 0);
    const toolChars = tools.reduce((sum, tool) => sum + tool.name.length + tool.descriptionChars + tool.schemaChars, 0);
    return { handle, layers: layers.map(layerSummary), tools, totals: { layerChars, toolChars, chars: layerChars + toolChars, tokens: Math.ceil((layerChars + toolChars) / 4) } };
  }

  async set(handle: string, name: string, text: string): Promise<PromptLayerMutation> {
    const layer = await this.#editable(handle, name);
    const file = name === "system" ? layer.sourcePath! : join(this.#factory.store.dir, "prompts", `${name}.md`);
    atomicWrite(file, text);
    const updated = (await this.list(handle, true) as AgentPromptLayers).layers.find((row) => row.name === name);
    if (!updated) throw new Error(`prompt layer "${name}" missing after save`);
    return { handle, name, layer: layerSummary(updated) };
  }

  async reset(handle: string, name: string): Promise<PromptLayerMutation> {
    if (name === "system") throw new Error("a charter has no default to reset to; edit it with prompts_set");
    await this.#editable(handle, name);
    rmSync(join(this.#factory.store.dir, "prompts", `${name}.md`), { force: true });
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