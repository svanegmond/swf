import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const config: Record<string, unknown> = {
  cron: { jobs: { pulse: { prompt: "check", every: "5m" }, sweep: { prompt: "sweep sources", every: "1h", runAs: "research" } } },
  settings: { team: { members: { research: { name: "Research", role: "r" } } } },
};

vi.mock("../../store.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store.ts")>();
  return {
    ...actual,
    store: { rpc: vi.fn(async () => []) },
    useApp: () => ({ activeId: 1, team: {}, topics: {}, convs: {} }),
    useConfig: (domain: string) => config[domain],
  };
});

import { CronJobsPanel } from "../../cron/CronJobsPanel.tsx";
import { CronView } from "./CronView.tsx";

describe("CronView", () => {
  it("renders jobs from config with the shared cron panel", () => {
    const html = renderToStaticMarkup(createElement(CronView));
    expect(html).toContain('data-view="cron"');
    expect(html).toContain('data-job="pulse"');
    expect(html).toContain("Every 5m");
    expect(html).toContain("Never run");
  });

  it("shows the next run, last run, and skip streak from a status payload", () => {
    const status = {
      schedulerTasks: 1,
      jobs: [{ name: "pulse", nextAt: Date.now() + 60_000, lastRun: { at: Date.now() - 120_000, status: "sent" }, skipStreak: 3 }],
    };
    const html = renderToStaticMarkup(createElement(CronJobsPanel, { jobs: config.cron ? (config.cron as any).jobs : {}, status }));
    const pulse = html.slice(html.indexOf('data-job="pulse"'), html.indexOf('data-job="sweep"'));
    expect(pulse).toMatch(/next \d/);
    expect(pulse).toMatch(/Last run [^<]*, sent/);
    expect(pulse).toContain("skipped ×3");
    const sweep = html.slice(html.indexOf('data-job="sweep"'));
    expect(sweep).toContain("Never run");
    expect(sweep).not.toContain("skipped");
  });

  it("groups jobs under the agent each runs as, with names from the roster, and jobs without runAs first", () => {
    const html = renderToStaticMarkup(createElement(CronView));
    const none = html.indexOf('data-run-as-heading=""');
    const research = html.indexOf('data-run-as-heading="research"');
    expect(none).toBeGreaterThan(-1);
    expect(html).not.toContain('data-run-as-heading="lead"');
    expect(html.slice(none, research)).toContain('data-job="pulse"');
    expect(html.slice(none, research)).toContain("Nobody");
    expect(html.slice(research)).toContain('data-job="sweep"');
    expect(html.slice(research)).toMatch(/>Research</);
  });
});
