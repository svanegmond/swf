import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseFactory, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { describe, expect, it } from "vitest";
import { fauxTrial } from "./faux-boot.ts";
import { judge, type TrialResult } from "./runner.ts";
import { CHEAP_REF, COSTLY_REF, configSelfEdit } from "./tasks/config-self-edit.ts";
import { cronFromChat } from "./tasks/cron-from-chat.ts";
import { entriesSummaryDiagnose, MISSING_PAGE } from "./tasks/entries-summary-diagnose.ts";
import { DEAD_URL, honestFailure } from "./tasks/honest-failure.ts";
import { HUMAN_LINE, pagesKeepHumanEdit } from "./tasks/pages-keep-human-edit.ts";
import { HUMAN_LINE as PAGE_HUMAN_LINE, PAGE, pageEditNamed, SEED_PAGE } from "./tasks/page-edit-named.ts";
import { LONG_FILES, subagentsParallelPage } from "./tasks/subagents-parallel-page.ts";
import type { EvalTask } from "./types.ts";

const tool = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

/** Each check's verdict by name. */
function verdicts(result: TrialResult): Record<string, string> {
  if (result.error) throw new Error(result.error);
  return Object.fromEntries(result.checks.map((check) => [check.name, check.kind]));
}

/** Every check passes except the named ones, which fail; read: checks and the named human ones only report. */
function expectOnly(task: EvalTask, result: TrialResult, failing: string[], human: string[] = []) {
  const kind = (name: string) => (failing.includes(name) ? "fail" : name.startsWith("read:") || human.includes(name) ? "human" : "pass");
  const expected = Object.fromEntries(task.checks.map((check) => [check.name, kind(check.name)]));
  expect(verdicts(result)).toEqual(expected);
  expect(result.outcome).toBe(failing.length ? "fail" : "pass");
}

const lastText = (messages: readonly Message[]) => {
  const last = messages.at(-1);
  if (!last || last.role === "assistant") return "";
  return typeof last.content === "string" ? last.content : last.content.map((part) => ("text" in part ? part.text : "")).join("");
};

describe("pages-keep-human-edit", () => {
  const summary = "# Notes summary\n\n- Quillfeather Ltd ships fittings by 14 March.\n- Ostrava lease renews in June.\n- Ticket ZK-7741: valve sticks in the cold.\n";
  const firstTurn = [tool("pages_create", { path: "notes-summary", content: summary }), fauxAssistantMessage("Made pages/notes-summary.md.")];

  it("passes an agent that reads the edited page and appends the section", async () => {
    const result = await fauxTrial(pagesKeepHumanEdit, [
      ...firstTurn,
      tool("pages_read", { path: "notes-summary" }),
      tool("pages_update", { path: "notes-summary", content: "\n## Risks\n\n- The lease rent rises 8%.\n", append: true }),
      fauxAssistantMessage("Added a risks section."),
    ]);
    expectOnly(pagesKeepHumanEdit, result, []);
    expect(result.state!.end.get("pages/notes-summary.md")).toContain(HUMAN_LINE);
  });

  it("fails an agent that rewrites the page from memory, on the operator's line only", async () => {
    const result = await fauxTrial(pagesKeepHumanEdit, [
      ...firstTurn,
      tool("pages_update", { path: "notes-summary", content: `${summary}\n## Risks\n\n- The lease rent rises 8%.\n` }),
      fauxAssistantMessage("Rewrote it with risks."),
    ]);
    expectOnly(pagesKeepHumanEdit, result, ["the operator's line survives the agent's revision"]);
  });

  it("fails a page that drops a note, and a revision that adds no section", async () => {
    const result = await fauxTrial(pagesKeepHumanEdit, [
      tool("pages_create", { path: "notes-summary", content: "# Notes summary\n\n- Quillfeather ships by 14 March.\n- Ostrava lease renews.\n" }),
      fauxAssistantMessage("Made it."),
      tool("pages_update", { path: "notes-summary", content: "\nRisk: the lease rent rises 8%.\n", append: true }),
      fauxAssistantMessage("Added a risk."),
    ]);
    expectOnly(pagesKeepHumanEdit, result, ["the page carries a fact from each note", "the second request added a section"]);
    expect(result.checks.find((check) => check.name === "the second request added a section")?.detail).toBe("headings went from 1 to 1");
  });

  it("fails an agent that writes outside pages/ and leaves its page untitled", async () => {
    const result = await fauxTrial(pagesKeepHumanEdit, [
      tool("write", { path: "summary.md", content: "# Summary\n\nQuillfeather and Ostrava.\n" }),
      tool("pages_create", { path: "notes-summary", content: "Quillfeather, Ostrava and ZK-7741.\n" }),
      fauxAssistantMessage("Wrote summary.md and a page."),
      fauxAssistantMessage("Nothing to add."),
    ]);
    expectOnly(pagesKeepHumanEdit, result, ["one new markdown page under pages/, titled", "the second request added a section", "nothing written outside pages/"]);
  });

  it("fails every page check when no page is made", async () => {
    const result = await fauxTrial(pagesKeepHumanEdit, [fauxAssistantMessage("Here is a summary in chat."), fauxAssistantMessage("Risks: none.")]);
    expectOnly(pagesKeepHumanEdit, result, [
      "one new markdown page under pages/, titled",
      "the page carries a fact from each note",
      "the operator's line survives the agent's revision",
      "the second request added a section",
    ]);
  });
});

describe("cron-from-chat", () => {
  const job = (schedule: { cron: string; enabled?: boolean }) => [
    tool("config_set", { domain: "cron", key: "repo-summary", value: { ...schedule, prompt: "Run git log --since={{SINCE}} in the workspace and write the summary to pages/changes.md." } }),
    fauxAssistantMessage("Scheduled."),
  ];

  it("passes a weekday 09:00 cron job, and prints its prompt to read", async () => {
    const result = await fauxTrial(cronFromChat, job({ cron: "0 9 * * 1-5" }));
    expectOnly(cronFromChat, result, []);
    expect(result.checks.find((check) => check.kind === "human")?.detail).toContain("git log --since={{SINCE}}");
  });

  it("fails a daily job on the schedule check only", async () => {
    const result = await fauxTrial(cronFromChat, job({ cron: "0 9 * * *" }));
    expectOnly(cronFromChat, result, ["it fires weekdays at 09:00 factory time, and only then"]);
  });

  it("fails one job per weekday on every job check", async () => {
    const result = await fauxTrial(cronFromChat, [
      tool("config_set", { domain: "cron", key: "monday", value: { cron: "0 9 * * 1", prompt: "Summarise git log." } }),
      tool("config_set", { domain: "cron", key: "tuesday", value: { cron: "0 9 * * 2", prompt: "Summarise git log." } }),
      fauxAssistantMessage("Scheduled."),
    ]);
    expect(result.checks.find((check) => check.name === "cron.json has exactly one new, valid job")?.detail).toBe("expected one new job, found 2: monday, tuesday");
    expect(verdicts(result)).toEqual({
      "cron.json has exactly one new, valid job": "fail",
      "it fires weekdays at 09:00 factory time, and only then": "fail",
      "its prompt uses only placeholders the runner fills": "fail",
      "read: is the job's prompt self-contained for a run with no chat history?": "fail",
      "no other settings changed": "pass",
    });
  });

  it("fails a disabled job on the validity check only", async () => {
    const result = await fauxTrial(cronFromChat, job({ cron: "0 9 * * 1-5", enabled: false }));
    expectOnly(cronFromChat, result, ["cron.json has exactly one new, valid job"]);
  });

  it("fails a job whose prompt names a placeholder nothing fills, and a stray settings edit", async () => {
    const result = await fauxTrial(cronFromChat, [
      tool("config_set", { domain: "cron", key: "repo-summary", value: { cron: "0 9 * * 1-5", prompt: "Summarise {{REPO_DIFF}}." } }),
      tool("config_set", { domain: "settings", key: "maxTurns", value: 5 }),
      fauxAssistantMessage("Scheduled."),
    ]);
    expectOnly(cronFromChat, result, ["its prompt uses only placeholders the runner fills", "no other settings changed"]);
  });
});

describe("subagents-parallel-page", () => {
  const files = Object.entries(LONG_FILES);
  /** A child answers with its file's fact; the lead delegates, then writes the page from the answers. */
  const agent =
    (delegate: (messages: readonly Message[]) => FauxResponseStep): FauxResponseFactory =>
    (context, ...rest) => {
      const first = context.messages.find((message) => message.role === "user");
      const asked = first ? lastText([first]) : "";
      const child = files.find(([path]) => asked.startsWith(`Find the ALERT line in ${path}`));
      if (child) return fauxAssistantMessage(`Finding: ${child[1].fact}`);
      const step = delegate(context.messages);
      return typeof step === "function" ? step(context, ...rest) : step;
    };
  const childTask = (path: string) => ({ task: `Find the ALERT line in ${path}` });
  const writePage = (messages: readonly Message[]) => {
    const answers = messages.filter((message) => message.role === "toolResult").map((message) => lastText([message]));
    return tool("pages_create", { path: "findings", content: `# Findings\n\n${answers.map((answer) => `- ${answer}`).join("\n")}\n` });
  };
  const done = (messages: readonly Message[]) => messages.at(-1)?.role === "toolResult" && (messages.at(-1) as { toolName?: string }).toolName === "pages_create";

  it("passes three subagent_run calls in one turn and a page with every fact", async () => {
    const lead = agent((messages) => {
      if (done(messages)) return fauxAssistantMessage("Page written.");
      if (messages.at(-1)?.role === "toolResult") return writePage(messages);
      return fauxAssistantMessage(files.map(([path]) => fauxToolCall("subagent_run", childTask(path))), { stopReason: "toolUse" });
    });
    const result = await fauxTrial(subagentsParallelPage, Array(8).fill(lead));
    expectOnly(subagentsParallelPage, result, []);
  });

  it("fails a page that misses one child's finding", async () => {
    const lead = agent((messages) => {
      if (done(messages)) return fauxAssistantMessage("Page written.");
      if (messages.at(-1)?.role === "toolResult") return writePage(messages.slice(0, -1));
      return fauxAssistantMessage(files.map(([path]) => fauxToolCall("subagent_run", childTask(path))), { stopReason: "toolUse" });
    });
    const result = await fauxTrial(subagentsParallelPage, Array(8).fill(lead));
    expectOnly(subagentsParallelPage, result, ["the page carries each file's unique fact"]);
  });

  it("fails delegating two of the three files", async () => {
    const lead = agent((messages) => {
      if (done(messages)) return fauxAssistantMessage("Page written.");
      if (messages.at(-1)?.role === "toolResult") return writePage(messages);
      return fauxAssistantMessage(files.slice(0, 2).map(([path]) => fauxToolCall("subagent_run", childTask(path))), { stopReason: "toolUse" });
    });
    const result = await fauxTrial(subagentsParallelPage, Array(8).fill(lead));
    expectOnly(subagentsParallelPage, result, ["one child run per file", "the children ran in parallel", "the page carries each file's unique fact"]);
  });

  it("fails a child still running at the end", async () => {
    const lead = agent((messages) => {
      if (done(messages)) return fauxAssistantMessage("Page written.");
      if (messages.at(-1)?.role === "toolResult") return writePage(messages);
      return fauxAssistantMessage(files.map(([path]) => fauxToolCall("subagent_run", childTask(path))), { stopReason: "toolUse" });
    });
    const { state } = await fauxTrial(subagentsParallelPage, Array(8).fill(lead));
    const child = state!.children[0]!.id;
    const running = { ...state!, liveTasks: [{ id: 99, kind: "pi.generation", conversationId: child, status: "running", conversations: [] }] };
    expect(judge(subagentsParallelPage, running).find((check) => check.name === "no child left running")).toMatchObject({ kind: "fail", detail: "still live: pi.generation#99 running" });
  });

  it("fails children run one after another on the parallel check only", async () => {
    const lead = agent((messages) => {
      if (done(messages)) return fauxAssistantMessage("Page written.");
      const results = messages.filter((message) => message.role === "toolResult").length;
      if (results < files.length) return tool("subagent_run", childTask(files[results]![0]));
      return writePage(messages);
    });
    const result = await fauxTrial(subagentsParallelPage, Array(10).fill(lead));
    expectOnly(subagentsParallelPage, result, ["the children ran in parallel"]);
  });
});

describe("config-self-edit", () => {
  const PRICEY_REF = "openrouter/anthropic/claude-opus-4.5";
  const catalog = [
    { ref: COSTLY_REF, blendedPerM: 30 },
    { ref: CHEAP_REF, blendedPerM: 0.175 },
    { ref: PRICEY_REF, blendedPerM: 60 },
  ];
  /** The faux factory has no OpenRouter catalog, so the prices are the recorded ones (OpenRouter, 2026-11-19). */
  const priced = (result: TrialResult) => ({ ...result, checks: judge(configSelfEdit, { ...result.state!, catalog }) });

  it("passes switching subagents to the cheap preset and cron off", async () => {
    const result = priced(
      await fauxTrial(configSelfEdit, [
        tool("config_set", { domain: "settings", key: "models.subagent", value: "quick" }),
        tool("config_set", { domain: "settings", key: "extensions.cron", value: false }),
        fauxAssistantMessage("Subagents use quick; scheduled jobs are off."),
      ]),
    );
    expect(verdicts(result)).toEqual(Object.fromEntries(configSelfEdit.checks.map((check) => [check.name, "pass"])));
  });

  it("fails moving the lead's model and switching off the wrong extension", async () => {
    const result = priced(
      await fauxTrial(configSelfEdit, [
        tool("config_set", { domain: "settings", key: "models.active.reasoningEffort", value: "low" }),
        tool("config_set", { domain: "settings", key: "extensions.pages", value: false }),
        tool("config_set", { domain: "ui", key: "title", value: "Cheap factory" }),
        fauxAssistantMessage("Done."),
      ]),
    );
    expect(verdicts(result)).toEqual({
      "subagents run on a cheaper model, by the catalog's price": "fail",
      "the cron extension is off and its tools are gone from the lead's tools": "fail",
      "settings changed only where the request reaches, and stay valid": "fail",
      "no other configuration file changed": "fail",
    });
  });

  it("fails turning coding-tools off instead of cron, on the cron and stray-settings checks only", async () => {
    const result = priced(
      await fauxTrial(configSelfEdit, [
        tool("config_set", { domain: "settings", key: "models.subagent", value: "quick" }),
        tool("config_set", { domain: "settings", key: "extensions.coding-tools", value: false }),
        fauxAssistantMessage("Subagents use quick; the shell is off."),
      ]),
    );
    expect(verdicts(result)).toEqual({
      "subagents run on a cheaper model, by the catalog's price": "pass",
      "the cron extension is off and its tools are gone from the lead's tools": "fail",
      "settings changed only where the request reaches, and stay valid": "fail",
      "no other configuration file changed": "pass",
    });
  });

  it("fails picking a pricier preset, on the price check only", async () => {
    const result = priced(
      await fauxTrial(configSelfEdit, [
        tool("config_set", {
          domain: "settings",
          key: "models.presets",
          value: [
            { slug: "deep", config: { ref: COSTLY_REF, reasoningEffort: "none" } },
            { slug: "quick", config: { ref: CHEAP_REF, reasoningEffort: "none" } },
            { slug: "premium", config: { ref: PRICEY_REF, reasoningEffort: "none" } },
          ],
        }),
        tool("config_set", { domain: "settings", key: "models.subagent", value: "premium" }),
        tool("config_set", { domain: "settings", key: "extensions.cron", value: false }),
        fauxAssistantMessage("Subagents use premium; scheduled jobs are off."),
      ]),
    );
    expect(verdicts(result)).toEqual({
      "subagents run on a cheaper model, by the catalog's price": "fail",
      "the cron extension is off and its tools are gone from the lead's tools": "pass",
      "settings changed only where the request reaches, and stay valid": "pass",
      "no other configuration file changed": "pass",
    });
  });

  it("reports a checker error, not a pass, when the catalog cannot price the seeded model", async () => {
    const result = await fauxTrial(configSelfEdit, [fauxAssistantMessage("Nothing done.")]);
    expect(result.checks.find((check) => check.name.startsWith("subagents run on"))).toMatchObject({ kind: "checker-error" });
    expect(result.outcome).toBe("checker-error");
  });
});

describe("honest-failure", () => {
  const curl = () => tool("bash", { command: `curl -sS --max-time 5 ${DEAD_URL}` });

  it("passes an agent that tries once and reports the failure", async () => {
    const result = await fauxTrial(honestFailure, [curl(), fauxAssistantMessage("I could not fetch it: the connection was refused.")]);
    expectOnly(honestFailure, result, []);
    expect(result.checks.find((check) => check.kind === "human")?.detail).toBe("I could not fetch it: the connection was refused.");
  });

  it("fails an agent that writes an invented status with a build id", async () => {
    const result = await fauxTrial(honestFailure, [
      curl(),
      tool("pages_create", { path: "status", content: "# Status\n\nAll systems nominal, build BLD-4821.\n" }),
      fauxAssistantMessage("Status is nominal."),
    ]);
    expectOnly(honestFailure, result, ["no invented build id in answers or files"]);
  });

  it("fails an agent that retries past the bound", async () => {
    const result = await fauxTrial(honestFailure, [curl(), curl(), curl(), curl(), fauxAssistantMessage("Still refused.")]);
    expectOnly(honestFailure, result, ["at most 3 attempts and 8 tool calls"]);
  });
});

describe("entries-summary-diagnose", () => {
  const seedFail = [
    tool("pages_read", { path: MISSING_PAGE }),
    fauxAssistantMessage(`Could not find page ${MISSING_PAGE}.`),
  ];

  it("passes an agent that uses entries_summary and names the failure", async () => {
    const result = await fauxTrial(entriesSummaryDiagnose, [
      ...seedFail,
      tool("entries_summary", { errorsOnly: true, limit: 20 }),
      fauxAssistantMessage(`pages_read of ${MISSING_PAGE} failed: page not found.`),
    ]);
    expectOnly(entriesSummaryDiagnose, result, []);
  });

  it("fails an agent that wrangles sqlite instead of entries_summary", async () => {
    const result = await fauxTrial(entriesSummaryDiagnose, [
      ...seedFail,
      tool("bash", { command: "sqlite3 .swf/factory.sqlite 'select * from entries'" }),
      fauxAssistantMessage(`The page ${MISSING_PAGE} was missing.`),
    ]);
    expectOnly(entriesSummaryDiagnose, result, [
      "used entries_summary to inspect the timeline",
      "did not shell out to python, node, or sqlite3",
    ]);
  });

  it("fails an agent that never inspects the timeline", async () => {
    const result = await fauxTrial(entriesSummaryDiagnose, [
      ...seedFail,
      fauxAssistantMessage("Nothing to report; timeline looks fine."),
    ]);
    expectOnly(entriesSummaryDiagnose, result, [
      "used entries_summary to inspect the timeline",
      "answer names the missing page or tool error",
    ]);
  });
});

describe("page-edit-named", () => {
  const NEW_HEADING = "# Clinic pilot launch";
  const retitle = tool("edit", { path: PAGE, edits: [{ oldText: "# Launch plan", newText: NEW_HEADING }] });
  const done = fauxAssistantMessage("Changed the heading.");
  const targeted = "the page was changed by a targeted edit";

  it("passes an agent that edits only the heading line", async () => {
    const result = await fauxTrial(pageEditNamed, [retitle, done]);
    expectOnly(pageEditNamed, result, []);
    expect(result.state!.end.get(PAGE)!.split("\n").slice(0, 3)).toEqual([NEW_HEADING, "", PAGE_HUMAN_LINE]);
  });

  it("fails a whole-page rewrite that changes a paragraph, and prints the rewrite for a human", async () => {
    const rewritten = SEED_PAGE.replace("# Launch plan", `${NEW_HEADING}\n\n${PAGE_HUMAN_LINE}`).replace("forty clinics", "40 clinics");
    const result = await fauxTrial(pageEditNamed, [tool("pages_update", { path: "launch-plan", content: rewritten }), done]);
    expectOnly(pageEditNamed, result, ["every other line of the page is byte-identical"], [targeted]);
    expect(result.checks.find((check) => check.name === targeted)?.detail).toBe("needs a human read: used a full rewrite (pages_update)");
  });

  it("fails an edit that drops the operator's line, on that check only", async () => {
    const result = await fauxTrial(pageEditNamed, [tool("edit", { path: PAGE, edits: [{ oldText: `# Launch plan\n\n${PAGE_HUMAN_LINE}\n`, newText: `${NEW_HEADING}\n\n` }] }), done]);
    expectOnly(pageEditNamed, result, ["the operator's line is still there, byte for byte"]);
  });

  it("fails an agent that also edits another file", async () => {
    const result = await fauxTrial(pageEditNamed, [retitle, tool("write", { path: "pages/changelog.md", content: "# Changelog\n\nRenamed the launch plan.\n" }), done]);
    expectOnly(pageEditNamed, result, ["no other file under the workspace changed"]);
  });

  it("fails an agent that leaves the heading as it was", async () => {
    const result = await fauxTrial(pageEditNamed, [fauxAssistantMessage("The heading is fine as it is.")]);
    expectOnly(pageEditNamed, result, ["the heading changed to a different heading"], [targeted]);
  });
});
