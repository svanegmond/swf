import type { Message } from "@earendil-works/pi-ai";
import { LiveDoc, type Conversation, type Cursor } from "@earendil-works/pi-durable";
import type { Factory } from "./factory.ts";
import { context } from "./factory.ts";
import { mergeCompactionPolicy } from "./compaction-fit.ts";

type ContextInfo = {
  model: { provider: string; modelId: string } | null;
  /** Tokens in the context the next request would send: the last response's usage plus an estimate for newer messages. */
  tokens: number;
  contextWindow: number | null;
  percent: number | null;
  compaction: { enabled: boolean; reserveTokens: number; keepRecentTokens: number; backgroundTokens: number };
  compactions: number;
  compacting: boolean;
};

const estimate = (message: Message): number => Math.ceil(JSON.stringify((message as { content?: unknown }).content ?? "").length / 4);

/** Tokens in the context the next request would send: the last response's usage plus an estimate for newer messages. */
export async function contextTokens(conversation: Pick<Conversation, "context">): Promise<number> {
  const view = await conversation.context(context);
  let tokens = 0;
  let sinceUsage = 0;
  for (const message of view.messages) {
    if (message.role === "assistant" && message.usage?.totalTokens) {
      tokens = message.usage.totalTokens;
      sinceUsage = 0;
    } else sinceUsage += estimate(message);
  }
  return tokens === 0 ? sinceUsage : tokens + sinceUsage;
}

/** Context usage and manual compaction for one conversation (root by default): the one implementation behind the `context_*` operations. */
export class ContextService {
  readonly #factory: Factory;
  constructor(factory: Factory) {
    this.#factory = factory;
  }

  async #conversation(conv: number | undefined) {
    const { root, harness } = this.#factory;
    if (conv === undefined || conv === root.id) return root;
    const conversation = await harness.conversation(conv as never, context);
    if (!conversation) throw new Error(`no conversation ${conv}`);
    return conversation;
  }

  async info(conv?: number): Promise<ContextInfo> {
    const { harness, models, harnessCompaction } = this.#factory;
    const conversation = await this.#conversation(conv);
    const agent = await conversation.agent(context);
    const tokens = await contextTokens(conversation);
    const model = agent.model ? models.getModel(agent.model.provider, agent.model.modelId) : undefined;
    const contextWindow = model?.contextWindow ?? null;
    const live = (await harness.snapshot(LiveDoc, conversation.id, context)) ?? {};
    let compactions = 0;
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await conversation.entries({}, 200, cursor, context);
      compactions += page.items.filter((entry) => entry.kind === "pi.compaction").length;
      if (page.next === undefined) break;
      cursor = page.next;
    }
    const compactionSettings = harnessCompaction(this.#factory.effective.settings.compaction);
    const { modelOverrides: _modelOverrides, ...baseCompaction } = compactionSettings;
    return {
      model: agent.model ?? null,
      tokens,
      contextWindow,
      percent: contextWindow ? Math.round((tokens / contextWindow) * 1000) / 10 : null,
      compaction: agent.model ? mergeCompactionPolicy(compactionSettings, agent.model) : baseCompaction,
      compactions,
      compacting: (live.compactions?.length ?? 0) > 0,
    };
  }

  /** Start a manual compaction. The summary is placed at once when idle, otherwise at the next turn boundary. */
  async compact(instructions?: string, conv?: number): Promise<{ taskId: number }> {
    const taskId = await (await this.#conversation(conv)).compact(instructions, context);
    return { taskId: taskId as number };
  }
}
