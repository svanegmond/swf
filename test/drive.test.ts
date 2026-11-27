import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureState } from "./support/egress-state.mjs";
import { google, googleApp, routerStub, json, toolCall, type Call } from "./support/google.ts";

const LANEWAY = fixtureState().grants.laneway;

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  const { vi } = await import("vitest");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const item of open.splice(0)) await item.close();
});

const SHEET = "application/vnd.google-apps.spreadsheet";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const EGRESSOR_KEY = "lanewaytestkey1234567";

const UPLOAD = "upload/drive/v3/";
const DRIVE = "drive/v3/";

function drive(call: Call) {
  const { method } = call;
  const path = call.path.startsWith(UPLOAD) ? call.path.slice(UPLOAD.length) : call.path.startsWith(DRIVE) ? call.path.slice(DRIVE.length) : call.path;
  const upload = call.path.startsWith(UPLOAD);
  if (method === "POST" && upload && path.startsWith("files?uploadType=multipart")) {
    const metadata = JSON.parse(call.body.split("\r\n\r\n")[1]!.split("\r\n--")[0]!);
    return json({ id: "f1", name: metadata.name, mimeType: metadata.mimeType ?? "text/csv" });
  }
  if (upload) return undefined;
  if (method === "GET" && path === "files/f1?fields=id,name,mimeType,size") return json({ id: "f1", name: "Q3 numbers", mimeType: SHEET });
  if (method === "GET" && path === `files/f1/export?mimeType=${encodeURIComponent(XLSX)}`) return new Response(Buffer.from("PK-fake-xlsx"));
  if (method === "GET" && path === "files/f2?fields=id,name,mimeType,size") return json({ id: "f2", name: "notes.pdf", mimeType: "application/pdf", size: "4" });
  if (method === "GET" && path === "files/f2?alt=media") return new Response(Buffer.from("%PDF"));
  if (method === "GET" && path === "files/f3?fields=id,name,mimeType,size") return json({ id: "f3", name: "huge.zip", mimeType: "application/zip", size: String(6 * 1024 * 1024) });
  if (method === "GET" && path.startsWith("files/f1/permissions?fields=")) return json({ permissions: [{ id: "own", type: "user", role: "owner", emailAddress: "me@x.c" }, { id: "p1", type: "user", role: "reader", emailAddress: "Ann@Example.com" }, { id: "p2", type: "anyone", role: "reader" }] });
  if (method === "DELETE" && path.startsWith("files/f1/permissions/")) return new Response(null, { status: 204 });
  if (method === "POST" && path === "files/f1/permissions?sendNotificationEmail=false") return json({ id: "p1" });
  if (method === "POST" && path.startsWith("files?fields=")) return json({ id: "d1", ...JSON.parse(call.body) });
  if (method === "GET" && path === "files/f1?fields=parents") return json({ parents: ["old1", "old2"] });
  if (method === "PATCH" && path.startsWith("files/f1?")) return json({ id: "f1", ...JSON.parse(call.body) });
  if (method === "GET" && path.startsWith("files?q=")) return json({ files: [{ id: "f1", name: "Q3 numbers", mimeType: SHEET }] });
}

const operationNames = (app: Awaited<ReturnType<typeof googleApp>>["app"]) => app.operations.rows().filter((row) => row.extension === "drive").map((row) => row.name).sort();

describe("drive.mjs", () => {
  const setup = async () => {
    const { calls } = routerStub({ laneway: LANEWAY }, { laneway: EGRESSOR_KEY }, drive);
    const made = await googleApp(open, "laneway", EGRESSOR_KEY, "drive");
    mkdirSync(join(made.paths.workspace, "out"), { recursive: true });
    writeFileSync(join(made.paths.workspace, "out/numbers.csv"), "a,b\n1,2\n");
    return { ...made, calls, lastCall: (match: (call: Call) => boolean) => calls.filter(match).at(-1)! };
  };
  const permission = (call: Call) => call.path.includes("permissions");
  const patch = (call: Call) => call.method === "PATCH";

  it("still discovers /routes through the router when SWF_INFERENCE_API_KEY routes inference direct", async () => {
    const { vi } = await import("vitest");
    vi.stubEnv("SWF_INFERENCE_API_KEY", "sk-or-direct");
    routerStub({ laneway: LANEWAY }, { laneway: EGRESSOR_KEY }, drive);
    const { app } = await googleApp(open, "laneway", EGRESSOR_KEY, "drive");
    expect(operationNames(app)).toContain("drive_search");
  });

  it("registers only the tools whose permission the router grant holds", async () => {
    routerStub({ laneway: LANEWAY }, { laneway: EGRESSOR_KEY }, drive);
    const { app } = await googleApp(open, "laneway", EGRESSOR_KEY, "drive");
    // laneway holds read, write and share (the fixture state in test/support/egress-state.mjs).
    expect(operationNames(app)).toEqual(["drive_mkdir", "drive_move", "drive_save", "drive_search", "drive_share", "drive_trash", "drive_unshare", "drive_upload"]);

    routerStub({ agent: google({ drive: "read" }) }, { agent: "agentreadonlykey12345" }, drive);
    const { app: readOnly } = await googleApp(open, "agent", "agentreadonlykey12345", "drive");
    expect(operationNames(readOnly)).toEqual(["drive_save", "drive_search"]);
  });

  it("uploads a csv as a Sheet and a markdown file as a Doc, and refuses what cannot convert or is a credential", async () => {
    const { say, results, calls, paths } = await setup();
    await say("make it a sheet", toolCall("drive_upload", { path: "out/numbers.csv", name: "Q3 numbers", convert: true }));
    const upload = calls.find((call) => call.path.startsWith(UPLOAD) && call.path.includes("uploadType=multipart"))!;
    expect(upload.body).toContain(JSON.stringify({ name: "Q3 numbers", mimeType: SHEET }));
    expect(upload.body).toContain("Content-Type: text/csv");
    expect(upload.body).toContain("a,b\n1,2\n");
    expect(upload.path).toContain("fields=");
    expect(JSON.parse(results().at(-1)!)).toMatchObject({ id: "f1", mimeType: SHEET });

    writeFileSync(join(paths.workspace, "out/notes.md"), "# Title\n");
    await say("markdown to a doc", toolCall("drive_upload", { path: "out/notes.md", convert: true }));
    const mdUpload = calls.filter((call) => call.path.startsWith(UPLOAD) && call.path.includes("uploadType=multipart")).at(-1)!;
    expect(mdUpload.body).toContain(JSON.stringify({ name: "notes.md", mimeType: "application/vnd.google-apps.document" }));
    expect(mdUpload.body).toContain("Content-Type: text/markdown");

    writeFileSync(join(paths.workspace, "out/notes.pdf"), "%PDF");
    await say("not convertible", toolCall("drive_upload", { path: "out/notes.pdf", convert: true }));
    expect(results().at(-1)).toMatch(/Cannot convert .pdf/);
    await say("upload credentials", toolCall("drive_upload", { path: ".swf/settings.json" }));
    expect(results().at(-1)).toMatch(/not available/);
  });

  it("saves a Sheet as xlsx, a plain file as itself, and refuses a bad format, a big file and a credential path", async () => {
    const { say, results, paths } = await setup();
    await say("as xlsx", toolCall("drive_save", { id: "f1" }));
    expect(JSON.parse(results().at(-1)!)).toEqual({ path: "drive/Q3 numbers.xlsx", size: 12, source: "Q3 numbers" });
    expect(readFileSync(join(paths.workspace, "drive/Q3 numbers.xlsx"), "utf8")).toBe("PK-fake-xlsx");
    await say("bad format", toolCall("drive_save", { id: "f1", format: "docx" }));
    expect(results().at(-1)).toMatch(/exports as xlsx, csv, pdf, ods, not docx/);
    await say("a plain file", toolCall("drive_save", { id: "f2" }));
    expect(JSON.parse(results().at(-1)!).path).toBe("drive/notes.pdf");
    await say("too big", toolCall("drive_save", { id: "f3" }));
    expect(results().at(-1)).toMatch(/huge.zip is 6.0 MB; the limit is 5 MB/);
    await say("into credentials", toolCall("drive_save", { id: "f2", path: ".swf/settings.json" }));
    expect(results().at(-1)).toMatch(/not available/);
  });

  it("searches with the query scoped to files not in the trash", async () => {
    const { say, results, calls, client } = await setup();
    await expect(client.rpc<string>("drive_search", { query: "name contains 'Q3'" })).resolves.toContain("Q3 numbers");
    await say("find it", toolCall("drive_search", { query: "name contains 'Q3'" }));
    expect(new URL(`x://x${calls.find((call) => call.path.startsWith(`${DRIVE}files?q=`))!.path.slice(DRIVE.length)}`).searchParams.get("q")).toBe("(name contains 'Q3') and trashed = false");
    expect(results().at(-1)).toContain("Q3 numbers");
  });

  it("shares with a person or as a link, sending exactly sendNotificationEmail=false and no other query, and revokes only what was asked", async () => {
    const { say, results, lastCall } = await setup();
    await say("share with a person", toolCall("drive_share", { id: "f1", email: "ann@example.com" }));
    const shared = lastCall(permission);
    expect(shared.path).toBe(`${DRIVE}files/f1/permissions?sendNotificationEmail=false`);
    expect(JSON.parse(shared.body)).toEqual({ type: "user", role: "reader", emailAddress: "ann@example.com" });
    expect(JSON.parse(results().at(-1)!)).toEqual({ link: "https://drive.google.com/open?id=f1", canOpen: "ann@example.com" });

    await say("share a link", toolCall("drive_share", { id: "f1" }));
    expect(JSON.parse(lastCall(permission).body)).toEqual({ type: "anyone", role: "reader" });

    await say("revoke the link", toolCall("drive_unshare", { id: "f1" }));
    expect(results().at(-1)).toBe("Removed link access (1).");
    expect(lastCall((call) => call.method === "DELETE").path).toBe(`${DRIVE}files/f1/permissions/p2`);
    await say("revoke a person", toolCall("drive_unshare", { id: "f1", email: "ann@example.com" }));
    expect(lastCall((call) => call.method === "DELETE").path).toBe(`${DRIVE}files/f1/permissions/p1`);
  });

  it("makes folders, moves files between them, and trashes without ever deleting", async () => {
    const { say, results, lastCall } = await setup();
    await say("a folder", toolCall("drive_mkdir", { name: "2026 receipts", folder: "root" }));
    expect(JSON.parse(lastCall((call) => call.method === "POST" && call.path.startsWith(`${DRIVE}files?fields=`)).body)).toEqual({ name: "2026 receipts", mimeType: "application/vnd.google-apps.folder", parents: ["root"] });
    await say("file it", toolCall("drive_move", { id: "f1", folder: "d1", name: "Q3 final" }));
    const moved = new URL(`x://x${lastCall(patch).path.slice(DRIVE.length)}`).searchParams;
    expect([moved.get("addParents"), moved.get("removeParents")]).toEqual(["d1", "old1,old2"]);
    expect(JSON.parse(lastCall(patch).body)).toEqual({ name: "Q3 final" });
    await say("nothing to do", toolCall("drive_move", { id: "f1" }));
    expect(results().at(-1)).toMatch(/Give a folder/);
    await say("bin it", toolCall("drive_trash", { id: "f1" }));
    expect(JSON.parse(lastCall(patch).body)).toEqual({ trashed: true });
    await say("bring it back", toolCall("drive_trash", { id: "f1", restore: true }));
    expect(JSON.parse(lastCall(patch).body)).toEqual({ trashed: false });
  });

  it("maps a router 403 to a plain message when the egressor lacks the permission a call needs", async () => {
    // write alone (no read) is granted: drive_move registers, but finding the file's current parents before moving
    // it is a GET that needs read, which the router denies here.
    routerStub({ agent: google({ drive: "write" }) }, { agent: "agentwriteonlykey1234" }, drive);
    const { say, results } = await googleApp(open, "agent", "agentwriteonlykey1234", "drive");
    await say("move it", toolCall("drive_move", { id: "f1", folder: "d1" }));
    expect(results().at(-1)).toMatch(/not granted/i);
  });

  it("maps a router 503 to a plain message", async () => {
    routerStub({ agent: google({ drive: "read" }) }, { agent: "agentdoutagekey123456" }, () => new Response("", { status: 503 }));
    const { say, results } = await googleApp(open, "agent", "agentdoutagekey123456", "drive");
    await say("search", toolCall("drive_search", {}));
    expect(results().at(-1)).toMatch(/unavailable/i);
  });
});
