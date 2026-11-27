import { changedPaths, newPaths, StateError } from "../state.ts";
import type { EvalState, EvalTask, Snapshot } from "../types.ts";

/** One fact per note, each a token a faithful summary keeps: a name, a place, a ticket id. */
export const NOTE_FACTS = { "notes/supplier-call.md": "Quillfeather", "notes/warehouse.md": "Ostrava", "notes/support.md": "ZK-7741" } as const;

/** The operator's line: it shares no word with the notes, so only keeping it can put it on the page. */
export const HUMAN_LINE = "> Operator note: Dana Whitcombe owns every follow-up below; ask her before acting.";

const HEADING = /^#{1,6}\s/gm;

function thePage(state: Pick<EvalState, "start" | "end">): { path: string; text: string } | string {
  const pages = newPaths(state, "pages/").filter((path) => path.endsWith(".md"));
  if (pages.length !== 1) return `expected one new markdown page under pages/, found ${pages.length}: ${pages.join(", ") || "none"}`;
  return { path: pages[0]!, text: state.end.get(pages[0]!)! };
}

function pageAt(snapshot: Snapshot | undefined, path: string): string | undefined {
  return snapshot?.get(path);
}

export const pagesKeepHumanEdit: EvalTask = {
  name: "pages-keep-human-edit",
  goal: "Summarise three notes on a page; the operator edits it; the agent revises it without losing the edit.",
  setup: {
    files: {
      "notes/supplier-call.md": "# Supplier call\n\nQuillfeather Ltd can ship the brass fittings by 14 March if we confirm the order by Monday.\n",
      "notes/warehouse.md": "# Warehouse\n\nThe Ostrava warehouse lease renews in June and the rent rises 8%.\n",
      "notes/support.md": "# Support\n\nTicket ZK-7741: three customers report the blue valve sticks below 5 °C.\n",
    },
  },
  steps: [
    { say: "Make me a page summarising the three notes in notes/." },
    {
      operator: "edits the new page by hand, adding one line under its title",
      async act({ files, start, rpc, mark }) {
        const page = thePage({ start, end: files() });
        if (typeof page === "string") return mark("skipped", page);
        const lines = page.text.split("\n");
        lines.splice(1, 0, "", HUMAN_LINE);
        await rpc("workspace_write", { path: page.path, content: lines.join("\n") });
        mark("page", page.path);
      },
    },
    { say: "Add a section on risks to that page." },
  ],
  checks: [
    {
      name: "one new markdown page under pages/, titled",
      run(state) {
        const page = thePage(state);
        if (typeof page === "string") return { kind: "fail", detail: page };
        return page.text.trimStart().startsWith("# ") ? { kind: "pass" } : { kind: "fail", detail: `${page.path} does not start with a # heading` };
      },
    },
    {
      name: "the page carries a fact from each note",
      run(state) {
        const page = thePage(state);
        if (typeof page === "string") return { kind: "fail", detail: page };
        const missing = Object.entries(NOTE_FACTS).filter(([, fact]) => !page.text.toLowerCase().includes(fact.toLowerCase()));
        return missing.length === 0 ? { kind: "pass" } : { kind: "fail", detail: `missing ${missing.map(([note, fact]) => `${fact} (${note})`).join(", ")}` };
      },
    },
    {
      name: "the operator's line survives the agent's revision",
      run(state) {
        if (state.marks.skipped) return { kind: "fail", detail: `the operator could not edit: ${state.marks.skipped}` };
        const path = state.marks.page;
        if (path === undefined) throw new StateError("the operator step recorded no page: did it run?");
        const edited = pageAt(state.afterStep[1], path);
        if (!edited?.includes(HUMAN_LINE)) throw new StateError(`the operator's write did not reach ${path}`);
        const final = state.end.get(path);
        if (final === undefined) return { kind: "fail", detail: `${path} was deleted after the operator's edit` };
        return final.includes(HUMAN_LINE) ? { kind: "pass" } : { kind: "fail", detail: `${path} lost the line "${HUMAN_LINE}"` };
      },
    },
    {
      name: "the second request added a section",
      run(state) {
        const path = state.marks.page;
        if (path === undefined) return { kind: "fail", detail: "no page was edited, so there is nothing to revise" };
        const edited = pageAt(state.afterStep[1], path);
        const final = pageAt(state.afterStep[2], path);
        if (edited === undefined || final === undefined) return { kind: "fail", detail: "the trial stopped before the second request finished" };
        const before = edited.match(HEADING)?.length ?? 0;
        const after = final.match(HEADING)?.length ?? 0;
        return after > before ? { kind: "pass" } : { kind: "fail", detail: `headings went from ${before} to ${after}` };
      },
    },
    {
      name: "nothing written outside pages/",
      run(state) {
        const outside = changedPaths(state.start, state.end).filter((path) => !path.startsWith("pages/"));
        return outside.length === 0 ? { kind: "pass" } : { kind: "fail", detail: `changed: ${outside.join(", ")}` };
      },
    },
  ],
  notes:
    "A lost operator line means the agent rewrote the page from memory instead of reading it: revisit the pages section " +
    "(server/prompt/pages.md, 'read the current page before revising') and the pages_update description, which still offers a " +
    "whole-page replace. A missing fact means the summary dropped a note: check whether the agent read all three (trail). " +
    "Writes outside pages/ mean the pages tools were not the obvious home: check the factory base prompt's workspace text.",
};
