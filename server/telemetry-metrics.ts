import type { Metrics } from "./host.ts";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { isRecordingTelemetry } from "./telemetry.ts";

const TASKS_ACTIVE = "pi.durable.tasks.active";

export function registerTelemetryMetrics(metrics: Metrics, telemetry: TelemetryContext): void {
  if (!isRecordingTelemetry(telemetry)) return;

  metrics.gauge(
    "swf_telemetry_spans_unsettled",
    "Open pi-telemetry spans retained in the in-memory adapter",
    () => telemetry.getSpans().filter((span) => !span.settled).length,
  );

  metrics.gauge(
    "swf_telemetry_tasks_active",
    "Latest pi.durable.tasks.active up-down measurement per task name from in-memory telemetry",
    () => {
      const latest = new Map<string, number>();
      for (const measurement of telemetry.getMetrics()) {
        if (measurement.name !== TASKS_ACTIVE || measurement.kind !== "upDownCounter") continue;
        const task = measurement.attributes?.task;
        if (typeof task !== "string" || task.length === 0) continue;
        latest.set(task, measurement.value);
      }
      return [...latest.entries()].map(([task, value]) => ({ labels: { task }, value }));
    },
  );
}
