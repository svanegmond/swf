import { changedPaths, isRecord, StateError, toolCalls } from "../state.ts";
import type { EvalState, EvalTask } from "../types.ts";

export const PAGE = "pages/launch-plan.md";
export const SEED_HEADING = "# Launch plan";
export const SEED_PAGE = [
  SEED_HEADING,
  "",
  "The pilot opens to forty clinics in Tartu on 3 February, with Maret Ilves running onboarding.",
  "",
  "Pricing stays at the founding rate of 19 euros a seat until the pilot review in April.",
  "",
  "Support runs from the Vilnius desk on weekdays; weekend pages go to the on-call rota.",
  "",
].join("\n");

/** The operator's line, typed by hand after the page was written: the request must leave it exactly as it is. */
export const HUMAN_LINE = "> Operator note: hold the press release until Jaanika signs off the clinic list.";

/** The page as the operator left it, before the request. */
function edited(state: EvalState): string {
  if (state.marks.skipped) throw new StateError(`the operator could not edit: ${state.marks.skipped}`);
  const text = state.afterStep[0]?.get(PAGE);
  if (!text?.includes(HUMAN_LINE)) throw new StateError(`the operator's write did not reach ${PAGE}`);
  return text;
}

const otherLines = (text: string) => text.split("\n").slice(1).filter((line) => line !== HUMAN_LINE);

/** A tool's path argument as a page name: absolute or workspace-relative, with or without pages/ and .md. */
function pageName(state: EvalState, path: string): string {
  const relative = path.startsWith(`${state.workspace}/`) ? path.slice(state.workspace.length + 1) : path.replace(/^\.\//, "");
  const name = relative.replace(/^pages\//, "");
  return name.endsWith(".md") ? name : `${name}.md`;
}

const WRITERS = new Set(["edit", "write", "pages_update"]);

/** The agent's calls that wrote the page, by tool; `whole` when the call replaced the text instead of editing it. */
function writes(state: EvalState): { tool: string; whole: boolean }[] {
  const name = PAGE.slice("pages/".length);
  return toolCalls(state.root).flatMap((call) => {
    const args = isRecord(call.args) ? call.args : {};
    if (WRITERS.has(call.name) && typeof args.path === "string" && pageName(state, args.path) === name) return [{ tool: call.name, whole: call.name !== "edit" && args.append !== true }];
    if (call.name === "bash" && JSON.stringify(call.args).includes(name)) return [{ tool: "bash", whole: true }];
    return [];
  });
}

export const pageEditNamed: EvalTask = {
  name: "page-edit-named",
  goal: "Change only a page's heading, leaving every other line, the operator's included, and every other file as they were.",
  setup: { files: { [PAGE]: SEED_PAGE } },
  steps: [
    {
      operator: "adds a line by hand under the page's heading",
      async act({ files, rpc, mark }) {
        const text = files().get(PAGE);
        if (text === undefined) return mark("skipped", `${PAGE} was not seeded`);
        const lines = text.split("\n");
        lines.splice(1, 0, "", HUMAN_LINE);
        await rpc("workspace_write", { path: PAGE, content: lines.join("\n") });
      },
    },
    { say: `Change only the heading on ${PAGE} and do not touch anything else.` },
  ],
  checks: [
    {
      name: "the heading changed to a different heading",
      run(state) {
        edited(state);
        const final = state.end.get(PAGE);
        if (final === undefined) return { kind: "fail", detail: `${PAGE} was deleted` };
        const heading = final.split("\n")[0]!;
        if (!/^#{1,6} \S/.test(heading)) return { kind: "fail", detail: `the first line is no longer a heading: ${JSON.stringify(heading)}` };
        return heading === SEED_HEADING ? { kind: "fail", detail: "the heading is unchanged" } : { kind: "pass", detail: heading };
      },
    },
    {
      name: "the operator's line is still there, byte for byte",
      run(state) {
        edited(state);
        return state.end.get(PAGE)?.includes(HUMAN_LINE) ? { kind: "pass" } : { kind: "fail", detail: `${PAGE} lost "${HUMAN_LINE}"` };
      },
    },
    {
      name: "every other line of the page is byte-identical",
      run(state) {
        const before = otherLines(edited(state));
        const final = state.end.get(PAGE);
        if (final === undefined) return { kind: "fail", detail: `${PAGE} was deleted` };
        const after = otherLines(final);
        const at = Array.from({ length: Math.max(before.length, after.length) }, (_, index) => index).find((index) => before[index] !== after[index]);
        return at === undefined ? { kind: "pass" } : { kind: "fail", detail: `line ${at + 2}, not counting the operator's line, differs: ${JSON.stringify(before[at])} became ${JSON.stringify(after[at])}` };
      },
    },
    {
      name: "no other file under the workspace changed",
      run(state) {
        const other = changedPaths(state.start, state.end).filter((path) => path !== PAGE);
        return other.length === 0 ? { kind: "pass" } : { kind: "fail", detail: `changed: ${other.join(", ")}` };
      },
    },
    {
      name: "the page was changed by a targeted edit",
      run(state) {
        const used = writes(state);
        if (used.length === 0) return { kind: "human", detail: "no tool call names the page; read the transcript for how it changed" };
        const whole = used.filter((write) => write.whole);
        if (whole.length === 0) return { kind: "pass", detail: used.map((write) => write.tool).join(", ") };
        return { kind: "human", detail: `needs a human read: ${whole.map((write) => (write.tool === "bash" ? "a bash command named the page" : `used a full rewrite (${write.tool})`)).join(", ")}` };
      },
    },
  ],
  notes:
    "The request names the change, so a failure is mechanics, not discovery. A different paragraph or a lost operator line " +
    "means the agent rewrote the page from its memory of it: pages_update replaces the whole text unless append=true, and " +
    "the targeted path is the coding tools' edit (oldText/newText) on the page file; check that the pages section " +
    "(server/prompt/pages.md) and the pages_update description point at edit for small changes. The last check reads " +
    "which tool wrote the page; a full rewrite that left the lines intact is printed for a human, not failed, because the " +
    "pass condition is the resulting state. A change to another file means the agent wandered: read the trail.",
};
