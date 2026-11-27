import { InMemoryTelemetryContext, NOOP_TELEMETRY_CONTEXT, type TelemetryContext } from "@earendil-works/pi-telemetry";

export function createHarnessTelemetry(): TelemetryContext {
  if (process.env.SWF_TELEMETRY === "0") return NOOP_TELEMETRY_CONTEXT;
  return new InMemoryTelemetryContext();
}

export function isRecordingTelemetry(telemetry: TelemetryContext): telemetry is InMemoryTelemetryContext {
  return telemetry !== NOOP_TELEMETRY_CONTEXT;
}
