import { useEffect, useState } from "react";
import { resolveSeat, type ModelSettings, type ResolvedSeat, type SeatModel } from "../../shared/model-config.ts";
import type { RootNode } from "../../shared/branches.ts";
import type { OperatorItem, StatusLine, TeamState } from "../../shared/team.ts";
import { THEMES } from "../../shared/themes.ts";
import { type ConversationRun, type RunSource } from "./run-state.ts";
import { selectedAgentHandle, store, useApp, useConfig, useTopic } from "./store.ts";

type Member = SeatModel & { name: string; role: string; accent?: string };
export type TeamSettings = { operator?: string; lead?: SeatModel; members: Record<string, Member> };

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

const SLOT_COUNT = 8;

/** Lead first, then members in roster order. Member N without its own accent takes theme slot N. */
function rosterAgents(team: TeamSettings | undefined, index: Record<string, number>, leadAccent: string): Agent[] {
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

type Waiting = { decisions: number; notes: number };

/** An agent's open decisions and unseen notes to the operator, oldest first. */
export function operatorItems(state: TeamState, handle: string): OperatorItem[] {
  return Object.values(state.operator)
    .filter((item) => item.agent === handle)
    .sort((a, b) => a.at - b.at);
}

/** What each agent waits on the operator for: its open decisions and unseen notes. */
export function waitingOn(agents: readonly Agent[], state: TeamState): Record<string, Waiting> {
  return Object.fromEntries(
    agents.map((agent) => {
      const items = operatorItems(state, agent.handle);
      const decisions = items.filter((item) => item.decision !== undefined).length;
      return [agent.handle, { decisions, notes: items.length - decisions }];
    }),
  );
}

/** The seat an agent runs on: its member entry, else Lead's `team.lead`. */
function agentSeat(agent: Agent, lead: SeatModel | undefined): SeatModel | undefined {
  return agent.member ?? lead;
}

/** What an agent runs on: its seat resolved against the presets. */
export function agentModel(agent: Agent, models: ModelSettings, lead: SeatModel | undefined): ResolvedSeat {
  return resolveSeat(models, agentSeat(agent, lead));
}

export function agentModelLabel(agent: Agent, models: ModelSettings, lead: SeatModel | undefined): string {
  const { preset, reasoningEffort } = agentModel(agent, models, lead);
  return reasoningEffort === "none" ? preset.slug : `${preset.slug} · ${reasoningEffort}`;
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

export function useTeam(): { agents: Agent[]; selected: Agent; operator: string; lead: SeatModel | undefined } {
  const app = useApp();
  const settings = useConfig("settings");
  const ui = useConfig("ui");
  const leadAccent = ui?.theme ? THEMES[ui.theme].vars["--accent"]! : "var(--accent)";
  const agents = rosterAgents(settings?.team, app.team, leadAccent);
  const handle = selectedAgentHandle(app);
  return { agents, selected: agents.find((agent) => agent.handle === handle) ?? agents[0]!, operator: settings?.team?.operator ?? "Operator", lead: settings?.team?.lead };
}

/** Live durable tasks: pushed on the tasks topic, read once at mount until the first push. */
export function useTasks(): TaskLike[] {
  const pushed = useTopic<TaskLike[]>("tasks");
  const [boot, setBoot] = useState<TaskLike[]>([]);
  useEffect(() => {
    store.rpc<TaskLike[]>("tasks_list").then(setBoot).catch(() => {});
  }, []);
  return pushed ?? boot;
}
