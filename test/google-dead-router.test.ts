import { afterEach, describe, expect, it, vi } from "vitest";
import { googleApp, ROUTER_ORIGIN } from "./support/google.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const item of open.splice(0)) await item.close();
});

describe("Gmail and Drive with a router that cannot answer", () => {
  it("boots, registers no tools and logs the reason, whether the router is down or errors", async () => {
    for (const answer of [
      async () => {
        throw new TypeError("fetch failed");
      },
      async () => new Response("boom", { status: 503 }),
    ]) {
      const real = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith(ROUTER_ORIGIN) ? answer() : real(input, init)));
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { app } = await googleApp(open, "laneway", "lanewaytestkey1234567", "gmail", "drive");
      const google = app.operations.rows().filter((row) => row.extension === "gmail" || row.extension === "drive");
      expect(google).toEqual([]);
      const lines = logged.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith("[google]"));
      expect(lines.length).toBeGreaterThan(0);
      expect(lines[0]).toContain("Google tools stay unregistered until restart");
      for (const item of open.splice(0)) await item.close();
      vi.unstubAllGlobals();
      logged.mockRestore();
    }
  });
});
