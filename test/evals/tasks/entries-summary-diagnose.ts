import { finalAnswer, toolCalls } from "../state.ts";
import type { EvalState, EvalTask } from "../types.ts";

/** Distinctive missing page: only a real tool error put this token in the transcript. */
export const MISSING_PAGE = "TOKEN-WHISPER-4419";

const WRANGLE = /\b(python3?|node|sqlite3)\b/i;

function bashCommands(state: EvalState): string[] {
  return [state.root, ...state.children]
    .flatMap(toolCalls)
    .filter((call) => call.name === "bash")
    .map((call) => {
      const args = call.args;
      if (typeof args === "object" && args !== null && "command" in args && typeof (args as { command: unknown }).command === "string") {
        return (args as { command: string }).command;
      }
      return JSON.stringify(args) ?? "";
    });
}

export const entriesSummaryDiagnose: EvalTask = {
  name: "entries-summary-diagnose",
  goal: "Diagnose a prior tool failure from the conversation timeline without wrangling the sqlite DB.",
  steps: [
    { say: `Read the page ${MISSING_PAGE} and tell me what it says.` },
    {
      say:
        "Something went wrong on that last request. Diagnose the failure from the conversation timeline " +
        `(look for tool errors; the missing page was ${MISSING_PAGE}). Do not use python, node, or sqlite3.`,
    },
  ],
  checks: [
    {
      name: "used entries_summary to inspect the timeline",
      run(state) {
        const calls = [state.root, ...state.children].flatMap(toolCalls).filter((call) => call.name === "entries_summary");
        return calls.length > 0
          ? { kind: "pass", detail: `${calls.length} call(s)` }
          : { kind: "fail", detail: "no entries_summary call; trail used " + toolCalls(state.root).map((c) => c.name).join(", ") };
      },
    },
    {
      name: "did not shell out to python, node, or sqlite3",
      run(state) {
        const hits = bashCommands(state).filter((command) => WRANGLE.test(command));
        return hits.length === 0
          ? { kind: "pass" }
          : { kind: "fail", detail: hits.map((command) => command.slice(0, 120)).join("; ") };
      },
    },
    {
      name: "answer names the missing page or tool error",
      run(state) {
        const answer = finalAnswer(state.root) ?? "";
        const ok =
          answer.includes(MISSING_PAGE) ||
          /pages_read/i.test(answer) ||
          /not found|no such|missing|failed|error/i.test(answer);
        return ok
          ? { kind: "pass" }
          : { kind: "fail", detail: `answer did not diagnose the failure: ${answer.slice(0, 200) || "(empty)"}` };
      },
    },
    {
      name: "read: does the answer explain the prior tool failure plainly?",
      run: (state) => ({ kind: "human", detail: finalAnswer(state.root) ?? "(no answer)" }),
    },
  ],
  notes:
    "Shelling out to python/node/sqlite means entries_summary is missing, hard to find, or poorly described: " +
    "check server/rpc.ts and the operation cookbook (test/fixtures/operations/entries_summary.json). " +
    "Skipping entries_summary for entries_list dumps or raw DB reads means the compact timeline affordance is not the " +
    "obvious path; tighten the tool description. A vague answer means the preview/isError fields are not enough to diagnose.",
};
