import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { imageToken, markdownImageUrl, workspaceFileUrl } from "../client/src/markdown-parse.ts";
import { fauxApp } from "./support/faux.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const open: { close(): Promise<void> }[] = [];
const trash: string[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
  for (const dir of trash.splice(0)) rmSync(dir, { recursive: true, force: true });
  delete process.env.SWF_KEY;
});

function raw(port: number, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("GET /w", () => {
  it("streams images, blocks the database and escapes, and does not serve html as a document", async () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-assets-"));
    const outside = mkdtempSync(join(tmpdir(), "swf-outside-"));
    trash.push(dir, outside);
    const secret = join(outside, "secret.txt");
    writeFileSync(secret, "SECRET-OUTSIDE");
    mkdirSync(join(dir, "pages"));
    writeFileSync(join(dir, "shot.png"), PNG);
    writeFileSync(join(dir, "pages", "nested.png"), PNG);
    writeFileSync(join(dir, "note.html"), "<script>alert(1)</script>");
    writeFileSync(join(dir, "pic.svg"), `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
    writeFileSync(join(dir, "factory.sqlite"), "SECRET-DB");
    writeFileSync(join(dir, "factory.sqlite-wal"), "SECRET-WAL");
    symlinkSync(secret, join(dir, "escape.png"));
    const { app } = await fauxApp({}, { dir });
    open.push(app);

    const png = await raw(app.port, "/w/shot.png");
    expect(png.status).toBe(200);
    expect(png.headers["content-type"]).toBe("image/png");
    expect(png.headers["x-content-type-options"]).toBe("nosniff");
    expect(png.body.equals(PNG)).toBe(true);

    const nested = await raw(app.port, "/w/pages/nested.png?cache=1");
    expect(nested.status).toBe(200);
    expect(nested.headers["content-type"]).toBe("image/png");
    expect(nested.body.equals(PNG)).toBe(true);

    const html = await raw(app.port, "/w/note.html");
    expect(html.status).toBe(200);
    expect(html.headers["content-type"]).toBe("application/octet-stream");
    expect(html.headers["content-disposition"]).toBe("attachment");
    expect(html.headers["x-content-type-options"]).toBe("nosniff");
    expect(html.body.toString("utf8")).toBe("<script>alert(1)</script>");

    const svg = await raw(app.port, "/w/pic.svg");
    expect(svg.status).toBe(200);
    expect(svg.headers["content-type"]).toBe("image/svg+xml");
    expect(svg.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");

    for (const path of ["/w/factory.sqlite", "/w/factory.sqlite-wal"]) {
      const blocked = await raw(app.port, path);
      expect(blocked.status).toBe(400);
      expect(blocked.body.toString("utf8")).not.toContain("SECRET");
    }

    const link = await raw(app.port, "/w/escape.png");
    expect(link.status).toBe(400);
    expect(link.body.toString("utf8")).not.toContain("SECRET-OUTSIDE");

    for (const path of ["/w/foo/../../etc/passwd", "/w/%2e%2e/%2e%2e/etc/passwd", "/w/foo%2F..%2F..%2Fetc%2Fpasswd"]) {
      const escaped = await raw(app.port, path);
      expect(escaped.status, path).toBe(400);
      expect(escaped.headers["content-type"]).toMatch(/text\/plain/);
    }

    expect((await raw(app.port, "/w/missing.png")).status).toBe(404);
    expect((await raw(app.port, "/w/pages")).status).toBe(404);
  });

  it("requires the bearer or cookie when a key is set", async () => {
    process.env.SWF_KEY = "s3cret";
    const dir = mkdtempSync(join(tmpdir(), "swf-assets-"));
    trash.push(dir);
    writeFileSync(join(dir, "shot.png"), PNG);
    const { app } = await fauxApp({}, { dir });
    open.push(app);
    expect((await raw(app.port, "/w/shot.png")).status).toBe(401);
    expect((await raw(app.port, "/api/health")).status).toBe(200);
    expect((await raw(app.port, "/w/shot.png", { authorization: "Bearer wrong" })).status).toBe(401);
    const bearer = await raw(app.port, "/w/shot.png", { authorization: "Bearer s3cret" });
    expect(bearer.status).toBe(200);
    expect(bearer.headers["content-type"]).toBe("image/png");
    expect(bearer.body.equals(PNG)).toBe(true);
    expect((await raw(app.port, "/w/shot.png", { cookie: "swf_key=s3cret" })).status).toBe(200);
  });
});

describe("markdown images against the server", () => {
  it("serves the bytes for every url the client builds for a workspace image", async () => {
    const dir = mkdtempSync(join(tmpdir(), "swf-assets-"));
    trash.push(dir);
    mkdirSync(join(dir, "pages"));
    const other = Buffer.concat([PNG, Buffer.from("-other")]);
    writeFileSync(join(dir, "pages", "shot.png"), PNG);
    writeFileSync(join(dir, "top.png"), other);
    writeFileSync(join(dir, "pages", "café.png"), PNG);
    const { app } = await fauxApp({}, { dir });
    open.push(app);
    const cases: [string, Buffer][] = [
      ["![a](./shot.png)", PNG],
      ["![a](../top.png)", other],
      ["![a](/w/top.png)", other],
      ["![a](café.png)", PNG],
      ["![a](shot.png?v=2)", PNG],
    ];
    for (const [token, bytes] of cases) {
      const src = imageToken(token, "pages/note.md")?.src;
      expect(src, token).toBeDefined();
      const res = await fetch(`http://127.0.0.1:${app.port}${src}`);
      expect(res.status, `${token} -> ${src}`).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes), token).toBe(true);
    }
  });
});

describe("markdown images", () => {
  it("resolves a relative href against the open page and refuses escapes", () => {
    expect(markdownImageUrl("./shot.png", "pages/note.md")).toBe("/w/pages/shot.png");
    expect(markdownImageUrl("shot.png", "pages/note.md")).toBe("/w/pages/shot.png");
    expect(markdownImageUrl("../shot.png", "pages/note.md")).toBe("/w/shot.png");
    expect(markdownImageUrl("../shot.png", "note.md")).toBeUndefined();
    expect(markdownImageUrl("../../etc/passwd", "pages/note.md")).toBeUndefined();
    expect(markdownImageUrl("./x.png", undefined)).toBeUndefined();
    expect(markdownImageUrl("https://cdn.example/a.png", "pages/note.md")).toBe("https://cdn.example/a.png");
    expect(markdownImageUrl("javascript:alert(1)", "pages/note.md")).toBeUndefined();
    expect(markdownImageUrl("//cdn.example/a.png", "pages/note.md")).toBeUndefined();
    expect(markdownImageUrl("/etc/passwd", "pages/note.md")).toBeUndefined();
    expect(markdownImageUrl("/w/pages/shot.png", "pages/note.md")).toBe("/w/pages/shot.png");
    expect(markdownImageUrl("/w/../../etc/passwd", "pages/note.md")).toBeUndefined();
    expect(markdownImageUrl("factory.sqlite", "note.md")).toBeUndefined();
    expect(workspaceFileUrl("pages/shot.png")).toBe("/w/pages/shot.png");
    expect(workspaceFileUrl("../etc/passwd")).toBeUndefined();
    expect(imageToken("![shot](./shot.png)", "pages/note.md")).toEqual({ alt: "shot", src: "/w/pages/shot.png" });
    expect(imageToken("![](./x.png)", undefined)).toEqual({ alt: "", src: undefined });
    expect(imageToken("plain", "pages/note.md")).toBeUndefined();
  });
});
