import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it, vi } from "vitest";
import { context } from "../server/factory.ts";
import { isRecordingTelemetry } from "../server/telemetry.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
  vi.unstubAllEnvs();
});

describe("HarnessOptions.telemetry", () => {
  it("records durable submission spans by default", async () => {
    vi.stubEnv("SWF_TELEMETRY", undefined);
    const { app, faux, factory } = await fauxApp();
    open.push(app);
    expect(isRecordingTelemetry(factory.telemetry)).toBe(true);
    faux.setResponses([fauxAssistantMessage("ok")]);
    await (await factory.root.submit({ type: "input", content: "trace me" }, context)).wait(context);
    if (!isRecordingTelemetry(factory.telemetry)) throw new Error("expected in-memory telemetry");
    const page = await factory.telemetry.findTraces({ limit: 20 });
    const names = page.traces.flatMap((trace) => trace.spans.map((span) => span.name));
    expect(names).toContain("pi.durable.submit");
  });

  it("uses the no-op adapter when SWF_TELEMETRY=0", async () => {
    vi.stubEnv("SWF_TELEMETRY", "0");
    const { app, factory } = await fauxApp();
    open.push(app);
    expect(isRecordingTelemetry(factory.telemetry)).toBe(false);
  });
});
