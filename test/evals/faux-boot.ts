import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
import { fauxApp } from "../support/faux.ts";
import { runTrial, type Boot, type TrialResult } from "./runner.ts";
import type { EvalTask } from "./types.ts";

/** The scripted model's ref; the runner seeds it as the active model. */
export const FAUX_MODEL = "faux/faux-1";

/** Boots the whole app in-process over the trial workspace, answering with a scripted faux agent. */
export function fauxBoot(responses: FauxResponseStep[]): Boot {
  return async (workspace) => {
    const { app } = await fauxApp({}, { dir: workspace, responses });
    return { wsUrl: `ws://127.0.0.1:${app.port}/ws`, close: () => app.close() };
  };
}

/** One trial of `task` against a faux agent, with a short wall clock. */
export function fauxTrial(task: EvalTask, responses: FauxResponseStep[]): Promise<TrialResult> {
  const dir = mkdtempSync(join(tmpdir(), `swf-eval-${task.name}-`));
  return runTrial({ task, boot: fauxBoot(responses), dir, modelRef: FAUX_MODEL, limits: { wallClockMs: 20_000, maxTurns: 20, maxPrompts: 10 } });
}
