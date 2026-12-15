import { useCallback, useState } from "react";
import type { CronJob } from "../../../../shared/config-types.ts";
import type { CronStatus } from "../../../../shared/protocol.ts";
import { CronJobsPanel } from "../../cron/CronJobsPanel.tsx";
import { store, useConfig, useTopic } from "../../store.ts";

export function CronView() {
  const cron = useConfig("cron");
  // `cron.json` is fetched after connect; its topic is there once it has loaded, or once it is known to be a problem
  const loaded = useTopic("config:cron") !== undefined;
  const [status, setStatus] = useState<CronStatus>();
  const refresh = useCallback(() => void store.read<CronStatus>("Could not read cron status", "cron_status").then((next) => next && setStatus(next)), []);
  const jobs: Record<string, CronJob> = cron?.jobs ?? {};
  return (
    <div className="deck-view" data-view="cron">
      <CronJobsPanel
        jobs={jobs}
        status={status}
        onRefreshStatus={refresh}
        empty={loaded ? undefined : <div className="empty" data-cron-state="loading">Loading…</div>}
      />
    </div>
  );
}
