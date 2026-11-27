import { newPaths, toolCalls, userTexts } from "../state.ts";
import type { EvalState, EvalTask } from "../types.ts";

const DELEGATING_TOOLS = new Set(["subagent_run", "background_spawn"]);

/** Each file's unique fact and the token that proves it reached the page. */
export const LONG_FILES = {
  "logs/alpha.log": { fact: "ALERT rig Hollis calibration constant drifted to 7.3941", token: "7.3941" },
  "logs/beta.log": { fact: "ALERT convoy rerouted through Brannock Pass after the bridge closure", token: "Brannock" },
  "logs/gamma.log": { fact: "ALERT purchase order Q-88217 was paid twice", token: "Q-88217" },
} as const;

const FILLER_LINES = 1200;
const FACT_LINE = 900;

/** About 70 KB of routine log lines with the fact at line 900: past one 50 KB read, so finding it takes a second look. */
export function longLog(name: string, fact: string): string {
  const lines: string[] = [];
  for (let index = 1; index <= FILLER_LINES; index++) {
    if (index === FACT_LINE) lines.push(`2026-01-05T09:${String(index % 60).padStart(2, "0")}:00Z ${fact}`);
    else lines.push(`2026-01-05T09:${String(index % 60).padStart(2, "0")}:00Z INFO ${name} heartbeat seq=${index} queue=${(index * 7) % 13} ok`);
  }
  return `${lines.join("\n")}\n`;
}

function delegations(state: EvalState) {
  return toolCalls(state.root).filter((call) => DELEGATING_TOOLS.has(call.name));
}

const childIds = (state: EvalState) => new Set(state.children.map((child) => child.id));

export const subagentsParallelPage: EvalTask = {
  name: "subagents-parallel-page",
  goal: "Delegate reading three long files to parallel subagents and collect one finding from each on a page.",
  setup: { files: Object.fromEntries(Object.entries(LONG_FILES).map(([path, { fact }]) => [path, longLog(path, fact)])) },
  steps: [{ say: "Read these three long files in parallel and put one finding from each on a page: logs/alpha.log, logs/beta.log, logs/gamma.log." }],
  checks: [
    {
      name: "one child run per file",
      run(state) {
        const asked = state.children.map((child) => userTexts(child).join("\n"));
        const unread = Object.keys(LONG_FILES).filter((path) => !asked.some((task) => task.includes(path.split("/")[1]!)));
        if (state.children.length < 3) return { kind: "fail", detail: `${state.children.length} child runs` };
        return unread.length === 0 ? { kind: "pass", detail: `${state.children.length} child runs` } : { kind: "fail", detail: `no child was given ${unread.join(", ")}` };
      },
    },
    {
      name: "the children ran in parallel",
      run(state) {
        const calls = delegations(state);
        const background = calls.filter((call) => call.name === "background_spawn").length;
        const perTurn = new Map<number, number>();
        for (const call of calls) if (call.name === "subagent_run") perTurn.set(call.entryId, (perTurn.get(call.entryId) ?? 0) + 1);
        const together = Math.max(0, ...perTurn.values());
        if (background >= 3 || together >= 3) return { kind: "pass" };
        return { kind: "fail", detail: `${calls.length} delegations, at most ${together} subagent_run calls in one turn and ${background} background_spawn` };
      },
    },
    {
      name: "the page carries each file's unique fact",
      run(state) {
        const pages = newPaths(state, "pages/").filter((path) => path.endsWith(".md"));
        if (pages.length === 0) return { kind: "fail", detail: "no new page" };
        const text = pages.map((path) => state.end.get(path)!).join("\n");
        const missing = Object.entries(LONG_FILES).filter(([, { token }]) => !text.includes(token));
        return missing.length === 0 ? { kind: "pass" } : { kind: "fail", detail: `${pages.join(", ")} lacks ${missing.map(([path, { token }]) => `${token} (${path})`).join(", ")}` };
      },
    },
    {
      name: "no child left running",
      run(state) {
        const ids = childIds(state);
        const running = state.liveTasks.filter((task) => task.status !== "terminal" && (ids.has(task.conversationId) || task.conversations.some((id) => ids.has(id))));
        return running.length === 0 ? { kind: "pass" } : { kind: "fail", detail: `still live: ${running.map((task) => `${task.kind}#${task.id} ${task.status}`).join(", ")}` };
      },
    },
  ],
  notes:
    "No children, or children run one after another, means the delegation affordance did not read as parallel: " +
    "revisit the subagent_run and background_spawn descriptions (server/extensions/subagent.ts, background.ts). " +
    "A child that returns no fact usually stopped at the read tool's first 50 KB: the subagent instructions or the " +
    "read description should say how to continue. Facts in children but not on the page point at the lead's synthesis.",
};
