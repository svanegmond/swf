import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, Harness, RegistryReader, ToolControl, ToolExecutionApi } from "@earendil-works/pi-durable";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { AgentRoots } from "./agent-roots.ts";
import type { AgentTask } from "./operations.ts";

/**
 * A token per conversation for its shell (`SWF_TOKEN`): `swfc_<conv>_<mac>`, an HMAC of the id under a key made at boot
 * and never stored. A restart invalidates every token, as it ends every shell.
 */
export class CallerTokens {
  readonly #key = randomBytes(32);

  mint(conv: ConversationId): string {
    return `swfc_${conv}_${this.#mac(conv)}`;
  }

  /** The conversation a token names, or undefined when it is not one of this boot's tokens. */
  verify(token: string | undefined): ConversationId | undefined {
    const match = token === undefined ? null : /^swfc_(\d+)_([0-9a-f]{64})$/.exec(token);
    if (!match) return undefined;
    const conv = Number(match[1]) as ConversationId;
    return timingSafeEqual(Buffer.from(this.#mac(conv), "hex"), Buffer.from(match[2]!, "hex")) ? conv : undefined;
  }

  #mac(conv: ConversationId): string {
    return createHmac("sha256", this.#key).update(`conv:${conv}`).digest("hex");
  }
}

/**
 * The agent conversation whose rights a shell call has. A helper's is the conversation that spawned it, followed up the
 * spawn chain; every other conversation (Lead's, a member's, a branch) is its own seat, so the rules its own tool calls
 * follow (a branch may not post) still hold. The call itself always acts on the token's own conversation.
 */
export async function shellSeat(harness: Harness, conv: ConversationId, context: Context): Promise<ConversationId> {
  const roots = (await harness.snapshot(AgentRoots, context)) ?? {};
  const seen = new Set<ConversationId>();
  let cur = conv;
  while (!seen.has(cur)) {
    seen.add(cur);
    const parent = roots[cur]?.spawnLeadId;
    if (parent === undefined) return cur;
    cur = parent;
  }
  return cur;
}

const DELEGATED = new Set(["snapshot", "watchDoc", "commit", "conversation", "now", "models"]);

/**
 * The task a shell call's operation runs with: conversation `conv`'s identity over the harness, with `seat`'s rights
 * when `conv` is a helper. No tool call stands behind it, so per-call members (output, details, memo, tasks) throw, and
 * of `control()` only a handoff works: it resets `conv` at its next boundary, as `session_new` asks. `settle()` waits for
 * that reset to be admitted.
 */
export function shellTask(harness: Harness, registry: RegistryReader, conv: ConversationId, seat: ConversationId, name: string, context: Context): AgentTask & { settle(): Promise<void> } {
  const own: Record<string, unknown> = {
    conversationId: conv,
    taskId: `shell-${randomUUID()}`,
    callId: `shell-${randomUUID()}`,
    registry: registry.snapshot(),
    env: undefined,
    outputWindow: undefined,
    agent: async (ctx: Context) => (await harness.conversation(conv, ctx))!.agent(ctx),
  };
  const api = new Proxy(own, {
    get(target, key) {
      if (typeof key !== "string") return undefined;
      if (Object.hasOwn(target, key)) return target[key];
      if (DELEGATED.has(key)) {
        const value = (harness as unknown as Record<string, unknown>)[key];
        return typeof value === "function" ? value.bind(harness) : value;
      }
      throw new Error(`${name} needs the agent's own tool call (api.${key} is not available to a shell call)`);
    },
  }) as unknown as ToolExecutionApi;
  const pending: Promise<void>[] = [];
  return {
    api,
    context,
    shell: true,
    ...(seat !== conv ? { seat } : {}),
    control: (request: ToolControl) => {
      if (request.terminate || request.addTools?.length || request.handoff === undefined) {
        throw new Error(`${name} with these options needs the agent's own tool call; from a shell only a handoff works`);
      }
      const handoff = request.handoff;
      pending.push((async () => {
        const target = await harness.conversation(conv, context);
        if (!target) throw new Error(`no conversation ${conv}`);
        await target.reset(handoff, context);
      })());
    },
    settle: async () => {
      await Promise.all(pending);
    },
  };
}
