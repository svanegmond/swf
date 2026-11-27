import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import { describe, expect, it, vi } from "vitest";
import { FileCredentialStore, resolveCredentialsPath } from "../server/credential-store.ts";

const oauth = (access: string) => ({ type: "oauth" as const, access, refresh: "r1", expires: 1, accountId: "acct" });
const dir = () => mkdtempSync(join(tmpdir(), "swf-cred-"));

describe("FileCredentialStore", () => {
  it("persists across instances with 0600 and keeps provider-specific fields", async () => {
    const file = join(dir(), "nested", "credentials.json");
    await new FileCredentialStore(file).modify("openai-codex", async () => oauth("a1"));
    const reopened = new FileCredentialStore(file);
    expect(await reopened.read("openai-codex")).toEqual(oauth("a1"));
    expect(await reopened.list()).toEqual([{ providerId: "openai-codex", type: "oauth" }]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("leaves no lock behind when the process exits after credentialLocksReleased mid-operation", () => {
    const file = join(dir(), "credentials.json");
    writeFileSync(file, "{}");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { existsSync } from "node:fs";
      import { setImmediate } from "node:timers/promises";
      import { FileCredentialStore, credentialLocksReleased } from ${JSON.stringify(join(import.meta.dirname, "..", "server", "credential-store.ts"))};
      const store = new FileCredentialStore(${JSON.stringify(file)});
      for (let i = 0; i < 100; i++) void store.read("openai-codex");
      while (!existsSync(${JSON.stringify(`${file}.lock`)})) await setImmediate();
      await credentialLocksReleased();
      process.exit(0);
    `], { encoding: "utf8" });
    expect(child.stderr).not.toMatch(/Error/);
    expect(child.status).toBe(0);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it("serializes concurrent modifies across store instances sharing the file", async () => {
    const file = join(dir(), "credentials.json");
    const stores = [new FileCredentialStore(file), new FileCredentialStore(file)];
    await stores[0].modify("openai-codex", async () => ({ type: "api_key", key: "0" }));
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        stores[i % 2].modify("openai-codex", async (current) => {
          const n = Number((current as { key: string }).key);
          await new Promise((done) => setTimeout(done, 5));
          return { type: "api_key", key: String(n + 1) };
        }),
      ),
    );
    expect(await stores[0].read("openai-codex")).toEqual({ type: "api_key", key: "20" });
  });

  it("deletes one provider and leaves the rest; undefined from modify leaves the entry", async () => {
    const store = new FileCredentialStore(join(dir(), "c.json"), ["a", "b"]);
    await store.modify("a", async () => oauth("a"));
    await store.modify("b", async () => oauth("b"));
    await store.modify("a", async () => undefined);
    await store.delete("b");
    expect((await store.list()).map((entry) => entry.providerId)).toEqual(["a"]);
  });

  it("fails loudly on a corrupt file instead of treating it as empty", async () => {
    const file = join(dir(), "c.json");
    const store = new FileCredentialStore(file);
    await store.modify("openai-codex", async () => oauth("a"));
    (await import("node:fs")).writeFileSync(file, "{not json");
    await expect(store.read("openai-codex")).rejects.toThrow("is not valid JSON");
    await expect(store.modify("openai-codex", async () => oauth("b"))).rejects.toThrow();
    expect(readFileSync(file, "utf8")).toBe("{not json");
  });
});

describe("shared Pi auth.json", () => {
  it("hides and preserves other providers' entries", async () => {
    const file = join(dir(), "auth.json");
    writeFileSync(file, JSON.stringify({ openrouter: { type: "api_key", key: "sk-pi" }, "openai-codex": oauth("a1") }));
    const store = new FileCredentialStore(file);
    expect(await store.read("openrouter")).toBeUndefined();
    expect(await store.list()).toEqual([{ providerId: "openai-codex", type: "oauth" }]);
    await expect(store.modify("openrouter", async () => ({ type: "api_key", key: "x" }))).rejects.toThrow("not stored");
    await store.modify("openai-codex", async () => oauth("a2"));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ openrouter: { type: "api_key", key: "sk-pi" }, "openai-codex": oauth("a2") });
  });

  it("holds the lock Pi's AuthStorage takes (proper-lockfile on the file)", async () => {
    const file = join(dir(), "auth.json");
    const store = new FileCredentialStore(file);
    await store.modify("openai-codex", async () => oauth("a1"));
    const release = await lockfile.lock(file, { retries: 0, stale: 30_000 });
    let done = false;
    const pending = store.modify("openai-codex", async () => oauth("a2")).then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(done).toBe(false);
    await release();
    await pending;
    expect(await store.read("openai-codex")).toEqual(oauth("a2"));
  });
});

describe("resolveCredentialsPath", () => {
  it("ignores a missing implicit file under HOME=SWF_ROOT but refuses an existing file there", () => {
    const home = dir();
    vi.stubEnv("HOME", home);
    try {
      expect(resolveCredentialsPath({}, home)).toBeUndefined();
      const file = join(home, ".pi", "agent", "auth.json");
      expect(existsSync(file)).toBe(false);
      mkdirSync(join(home, ".pi", "agent"), { recursive: true });
      writeFileSync(file, "{}");
      expect(() => resolveCredentialsPath({}, home)).toThrow("outside SWF_ROOT");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("rejects an explicit agent directory inside the workspace even when its file is missing", () => {
    expect(() => resolveCredentialsPath({ PI_CODING_AGENT_DIR: "/srv/root/.pi/agent" }, "/srv/root")).toThrow("outside SWF_ROOT");
  });
  it("defaults to Pi's auth.json and honors PI_CODING_AGENT_DIR and SWF_CREDENTIALS_FILE", () => {
    expect(resolveCredentialsPath({ PI_CODING_AGENT_DIR: "/home/u/.pi/agent" }, "/srv/root")).toBe("/home/u/.pi/agent/auth.json");
    expect(resolveCredentialsPath({ SWF_CREDENTIALS_FILE: "/etc/swf/cred.json" }, "/srv/root")).toBe("/etc/swf/cred.json");
  });
  it("accepts a default path whose directory does not exist yet, and reading it creates nothing", async () => {
    const root = dir();
    const file = resolveCredentialsPath({ PI_CODING_AGENT_DIR: join(root, "no", "agent") }, join(root, "ws"));
    expect(file).toBe(join(root, "no", "agent", "auth.json"));
    if (!file) throw new Error("expected a credential path outside the workspace");
    const store = new FileCredentialStore(file);
    expect(await store.list()).toEqual([]);
    expect(await store.read("openai-codex")).toBeUndefined();
    expect(existsSync(join(root, "no"))).toBe(false);
  });
  it("refuses a relative path or a path inside SWF_ROOT", () => {
    expect(() => resolveCredentialsPath({ SWF_CREDENTIALS_FILE: "cred.json" }, "/srv/root")).toThrow("absolute");
    expect(() => resolveCredentialsPath({ SWF_CREDENTIALS_FILE: "/srv/root/.swf/cred.json" }, "/srv/root")).toThrow("outside SWF_ROOT");
    expect(() => resolveCredentialsPath({ SWF_CREDENTIALS_FILE: "/srv/rootless/c.json" }, "/srv/root")).not.toThrow();
    expect(() => resolveCredentialsPath({ SWF_CREDENTIALS_FILE: "/srv/root/..x/c.json" }, "/srv/root")).toThrow("outside SWF_ROOT");
  });
});
