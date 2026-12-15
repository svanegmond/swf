import { AFTER_FAILED_RUN } from "../../../shared/after-failed-run.ts";
import { useConfig } from "../store.ts";
import { Card, SectionHead, Segmented } from "../ui.tsx";
import { setSetting, useRpcError, Err } from "./settings-helpers.tsx";

const AFTER_FAILED_RUN_LABELS: Record<string, string> = { keep: "Keep queued", continue: "Run next", withdraw: "Drop queued" };

/** How every agent's run loop behaves. */
export function BehaviourSection() {
  const settings = useConfig("settings");
  const { error, run } = useRpcError();
  return (
    <>
      <SectionHead title="Run behaviour" />
      <div className="stack">
        {settings?.afterFailedRun && (
          <Card title="After a failed run">
            <Segmented
              attr="data-after-failed-run"
              value={settings.afterFailedRun}
              options={[...AFTER_FAILED_RUN]}
              labels={AFTER_FAILED_RUN_LABELS}
              onChange={(value) => void run(setSetting("afterFailedRun", value))}
            />
          </Card>
        )}
        <Err text={error} />
      </div>
    </>
  );
}
