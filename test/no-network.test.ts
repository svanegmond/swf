import { execFile } from "node:child_process";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const GUARD = new URL("./support/no-network.mjs", import.meta.url).pathname;

let server: http.Server;
let port: number;
let hits = 0;

beforeAll(async () => {
  server = http.createServer((_req, res) => {
    hits++;
    res.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

function causeMessage(error: unknown): string {
  const e = error as { message?: string; cause?: unknown };
  return `${e.message ?? ""} ${e.cause ? causeMessage(e.cause) : ""}`;
}

describe("test egress guard", () => {
  it("refuses fetch to a public host", async () => {
    const error = await fetch("https://example.com/").then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).not.toBeNull();
    expect(causeMessage(error)).toMatch(/Test egress blocked: refused TCP connection to example\.com:443.*injected fetch or a local fake/);
  });

  it("refuses a raw node:https request", async () => {
    const error = await new Promise<Error>((resolve, reject) => {
      const req = https.request("https://example.com/", () => reject(new Error("request was sent")));
      req.on("error", resolve);
      req.end();
    });
    expect(error.message).toMatch(/Test egress blocked: refused TCP connection to example\.com:443/);
  });

  it("refuses a public IP literal", async () => {
    const error = await fetch("http://93.184.216.34/").then(
      () => null,
      (e: unknown) => e,
    );
    expect(causeMessage(error)).toMatch(/refused TCP connection to 93\.184\.216\.34:80/);
  });

  it("reaches a loopback server by IP and by localhost", async () => {
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("ok");
    const before = hits;
    expect(await (await fetch(`http://localhost:${port}/`)).text()).toBe("ok");
    expect(hits).toBe(before + 1);
  });

  it("is disabled by SWF_TEST_ALLOW_NETWORK=1", async () => {
    const script = `import("${GUARD}").then(async () => {
      const r = await fetch("http://127.0.0.1:${port}/");
      console.log("status", r.status);
    }).catch((e) => { console.error(String(e)); process.exit(1); });`;
    // Async spawn: the loopback server lives in this process, so its event loop must stay free.
    const run = (code: string, env: Record<string, string>) =>
      new Promise<string>((resolve) => {
        execFile(process.execPath, ["-e", code], { env: { ...process.env, ...env }, encoding: "utf8" }, (_e, stdout, stderr) => resolve(stdout + stderr));
      });
    const on = await run(script, { SWF_TEST_ALLOW_NETWORK: "1" });
    expect(on).toContain("status 200");
    // Guard off: the same probe against a public host would connect; guard on blocks it without leaving the machine.
    const blockedScript = `import("${GUARD}").then(() => fetch("http://93.184.216.34/")).catch((e) => { console.log(String(e.cause?.message ?? e)); });`;
    const off = await run(blockedScript, { SWF_TEST_ALLOW_NETWORK: "" });
    expect(off).toContain("Test egress blocked");
  });
});
