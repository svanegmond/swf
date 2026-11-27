import { describe, expect, it } from "vitest";
import type { Report } from "@earendil-works/pi-durable";
import { RecentReports, summarizeReport } from "../server/recent-reports.ts";
import { fauxApp } from "./support/faux.ts";

const fault = (overrides: Partial<Report> & Pick<Report, "kind" | "error">): Report => overrides as Report;

describe("recentReports ring", () => {
  it("summarizes task_faulted and extension_error with structured fields", () => {
    expect(
      summarizeReport(
        fault({
          kind: "task_faulted",
          error: new Error("phase blew up"),
          task: { id: 7 as never, kind: "swf.generation", conversationId: 1 as never },
          extension: "factory",
          reason: "threw",
        }),
        1_700_000_000_000,
      ),
    ).toEqual({
      at: 1_700_000_000_000,
      kind: "task_faulted",
      message: "phase blew up",
      taskId: 7,
      taskKind: "swf.generation",
      conversationId: 1,
      extension: "factory",
      reason: "threw",
    });

    expect(
      summarizeReport(
        fault({
          kind: "extension_error",
          error: new Error("hook failed"),
          extension: "cron",
          conversationId: 3 as never,
        }),
        1_700_000_000_001,
      ),
    ).toEqual({
      at: 1_700_000_000_001,
      kind: "extension_error",
      message: "hook failed",
      extension: "cron",
      conversationId: 3,
    });
  });

  it("evicts the oldest rows when the cap is exceeded", () => {
    const ring = new RecentReports(3);
    for (let i = 0; i < 5; i++) {
      ring.push(fault({ kind: "extension_error", error: new Error(`e${i}`), extension: "x" }), i);
    }
    expect(ring.list().map((row) => row.message)).toEqual(["e2", "e3", "e4"]);
  });

  it("surfaces captured reports on factory_status", async () => {
    const { app, factory } = await fauxApp();
    try {
      const empty = (await app.operations.callFromBrowser("factory_status", {})) as {
        recentReports: unknown[];
        revision: string | null;
      };
      expect(empty.recentReports).toEqual([]);
      expect(empty.revision === null || typeof empty.revision === "string").toBe(true);

      // Same push path Harness onReport uses (factory.recentReports.push inside openFactory).
      factory.recentReports.push(
        fault({
          kind: "task_faulted",
          error: new Error("live fault"),
          task: { id: 9 as never, kind: "swf.tool", conversationId: 1 as never },
          reason: "threw",
        }),
      );
      factory.recentReports.push(
        fault({ kind: "extension_error", error: new Error("ext boom"), extension: "pages" }),
      );

      const status = (await app.operations.callFromBrowser("factory_status", {})) as {
        recentReports: { kind: string; message: string }[];
      };
      expect(status.recentReports).toEqual([
        expect.objectContaining({ kind: "task_faulted", message: "live fault" }),
        expect.objectContaining({ kind: "extension_error", message: "ext boom" }),
      ]);
    } finally {
      await app.close();
    }
  });
});
