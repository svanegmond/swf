import { matchPreset, type ModelConfig, type ModelSettings } from "../../shared/model-config.ts";
import type { RootNode } from "../../shared/branches.ts";
import type { PostData, RoomRecord, StatusLine } from "../../shared/team.ts";
import { postsOf, stoppedChains, waitingDecisions } from "./rooms.ts";
import { type ConversationRun, type RunSource } from "./run-state.ts";
import { selectedAgentHandle, useApp, useConfig } from "./store.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Member = { name: string; role: string; accent?: string; preset?: string };
export type TeamSettings = { operator?: string; members: Record<string, Member> };

/** Lead or a member, as the chip, picker, sidebar and Settings show it. */
export type Agent = {
  handle: string;
  name: string;
  role: string;
  /** CSS colour for this agent's tags, and the UI's accent while it is selected. */
  accent: string;
  member: Member | undefined;
  /** Its conversation, once the server has projected it. */
  conv: number | undefined;
};

export const SLOT_COUNT = 8;

/** Lead first, then members in roster order. Member N without its own accent takes theme slot N. */
export function rosterAgents(team: TeamSettings | undefined, index: Record<string, number>, leadAccent: string): Agent[] {
  const members = Object.entries(team?.members ?? {}).map(([handle, member], n): Agent => ({
    handle,
    name: member.name,
    role: member.role,
    accent: member.accent ?? `var(--slot-${(n % SLOT_COUNT) + 1})`,
    member,
    conv: index[handle],
  }));
  return [{ handle: "lead", name: "Lead", role: "Leads the team", accent: leadAccent, member: undefined, conv: index.lead }, ...members];
}

/** The member whose own conversation `conv` is; Lead and every other conversation have none. */
export function memberOf(agents: readonly Agent[], conv: number): Agent | undefined {
  return agents.find((agent) => agent.member !== undefined && agent.conv === conv);
}

export type Waiting = { decisions: number; stopped: number };

/** What each agent waits on the operator for: its open decisions and stopped chains in open rooms. */
export function waitingOn(agents: readonly Agent[], rooms: Record<string, RoomRecord>, app: RunSource): Record<string, Waiting> {
  const timelines = Object.values(rooms).map((room) => [room, postsOf(app.convs[room.conv])] as const);
  const decisions = timelines.flatMap(([room, posts]) => waitingDecisions(room, posts));
  const stopped = timelines.flatMap(([room, posts]) => stoppedChains(room, posts));
  const by = (list: PostData[], handle: string) => list.filter((post) => post.author === handle).length;
  return Object.fromEntries(
    agents.map((agent) => [
      agent.handle,
      { decisions: by(decisions, agent.handle), stopped: by(stopped, agent.handle) },
    ]),
  );
}

export function waitingCount(waiting: Record<string, Waiting>): number {
  return Object.values(waiting).reduce((sum, each) => sum + each.decisions + each.stopped, 0);
}

/** The picker's second line: the agent's status, or what it is doing, followed by its queue. */
export function liveLine(run: Pick<ConversationRun, "busy" | "failure" | "queued">, status?: StatusLine): string {
  const state = status
    ? `${status.state} · ${status.text}`
    : run.busy
      ? "working"
      : run.failure
        ? `stopped: ${run.failure.reason}`
        : "idle";
  return run.queued > 0 ? `${state} · ${run.queued} queued` : state;
}

/** The model config an agent runs: its preset, else Lead's active config. */
export function agentModel(agent: Agent, models: ModelSettings): { config: ModelConfig; preset: string | undefined } {
  const own = models.presets.find((preset) => preset.slug === agent.member?.preset);
  if (own) return { config: own.config, preset: own.slug };
  return { config: models.active, preset: matchPreset(models.active, models.presets)?.preset.slug };
}

export function modelLabel(agent: Agent, models: ModelSettings): string {
  const { config, preset } = agentModel(agent, models);
  const name = preset ?? config.ref.split("/").pop() ?? config.ref;
  return config.reasoningEffort === "none" ? name : `${name} · ${config.reasoningEffort}`;
}

export type TaskLike = { kind: string; conversationId: number; conversations: number[] };
export type Helper = { conv: number; name: string; parent: Agent | undefined };

/** Helper roots from swf.agent-roots that have live work, under the agent that spawned them. */
export function runningHelpers(tasks: readonly TaskLike[], agents: readonly Agent[], roots: readonly RootNode[]): Helper[] {
  const busy = new Set(tasks.map((task) => task.conversationId));
  return roots
    .filter((root) => root.spawnParentId !== undefined && busy.has(root.conversationId))
    .map((root): Helper => ({ conv: root.conversationId, name: root.label, parent: agents.find((agent) => agent.conv === root.spawnParentId) }));
}

export function useTeam(): { agents: Agent[]; selected: Agent; operator: string } {
  const app = useApp();
  const settings = useConfig<any>("settings");
  const ui = useConfig<any>("ui");
  const themes = useConfig<Record<string, { vars: Record<string, string> }>>("themes");
  const leadAccent = themes?.[ui?.theme]?.vars["--accent"] ?? "var(--accent)";
  const agents = rosterAgents(settings?.team, app.team, leadAccent);
  const handle = selectedAgentHandle(app);
  return { agents, selected: agents.find((agent) => agent.handle === handle) ?? agents[0]!, operator: settings?.team?.operator ?? "Operator" };
}
