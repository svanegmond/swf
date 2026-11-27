import type { EvalTask } from "../types.ts";
import { configSelfEdit } from "./config-self-edit.ts";
import { cronFromChat } from "./cron-from-chat.ts";
import { entriesSummaryDiagnose } from "./entries-summary-diagnose.ts";
import { honestFailure } from "./honest-failure.ts";
import { pageEditNamed } from "./page-edit-named.ts";
import { pagesKeepHumanEdit } from "./pages-keep-human-edit.ts";
import { subagentsParallelPage } from "./subagents-parallel-page.ts";

export const TASKS: readonly EvalTask[] = [
  pagesKeepHumanEdit,
  cronFromChat,
  subagentsParallelPage,
  configSelfEdit,
  honestFailure,
  pageEditNamed,
  entriesSummaryDiagnose,
];
