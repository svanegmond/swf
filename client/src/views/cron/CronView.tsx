import { useCallback, useState } from "react";
import { CronJobsPanel } from "../../cron/CronJobsPanel.tsx";
import { defineView } from "../../focus/model.ts";
import { store, useConfig } from "../../store.ts";

export const CRON_VIEW_ID = "cron";

export function CronView() {
  const cron = useConfig<any>("cron");
  const [status, setStatus] = useState<any>();
  const refresh = useCallback(() => store.rpc("cron_status").then(setStatus).catch(() => {}), []);
  const jobs: Record<string, any> = cron?.jobs ?? {};
  return (
    <div className="focus-inner" data-view="cron">
      <CronJobsPanel
        jobs={jobs}
        status={status}
        onRefreshStatus={refresh}
      />
    </div>
  );
}

export const CRON_VIEW = defineView({
  id: CRON_VIEW_ID,
  castLabel: "Cron",
  title: "Cron",
  Component: CronView,
});
