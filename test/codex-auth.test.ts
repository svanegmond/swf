import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileCredentialStore } from "../server/credential-store.ts";
import { createFactoryModels } from "../server/models.ts";

const jwt = (account: string) =>
  `h.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: account } })).toString("base64url")}.s`;
const storeFile = () => join(mkdtempSync(join(tmpdir(), "swf-codex-")), "credentials.json");

afterEach(() => vi.unstubAllGlobals());

async function expiredStore(file: string) {
  const store = new FileCredentialStore(file);
  await store.modify("openai-codex", async () => ({ type: "oauth", access: jwt("old"), refresh: "refresh-1", expires: Date.now() - 1000, accountId: "old" }));
  return store;
}

describe("Codex OAuth through the file store", () => {
  it("refreshes an expired credential once under concurrency across stores and persists the rotation", async () => {
    const file = storeFile();
    await expiredStore(file);
    let refreshCalls = 0;
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      refreshCalls++;
      expect(String(init.body)).toContain("refresh-1");
      await new Promise((done) => setTimeout(done, 20));
      return new Response(JSON.stringify({ access_token: jwt("new"), refresh_token: "refresh-2", expires_in: 3600 }), { status: 200 });
    });
    const a = await createFactoryModels({}, new FileCredentialStore(file));
    const b = await createFactoryModels({}, new FileCredentialStore(file));
    const auths = await Promise.all([a.models.getAuth("openai-codex"), b.models.getAuth("openai-codex"), a.models.getAuth("openai-codex")]);
    expect(refreshCalls).toBe(1);
    for (const auth of auths) expect(auth?.auth.apiKey).toBe(jwt("new"));
    const persisted = await new FileCredentialStore(file).read("openai-codex");
    expect(persisted).toMatchObject({ type: "oauth", refresh: "refresh-2" });
    const restarted = await createFactoryModels({}, new FileCredentialStore(file));
    expect((await restarted.models.getAuth("openai-codex"))?.auth.apiKey).toBe(jwt("new"));
    expect(refreshCalls).toBe(1);
  });

  it("surfaces a revoked refresh token as an auth error, keeps the credential, and never falls back to an API key", async () => {
    const file = storeFile();
    const store = await expiredStore(file);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
    const { models } = await createFactoryModels({}, store);
    await expect(models.getAuth("openai-codex")).rejects.toMatchObject({ code: "oauth" });
    expect(await store.read("openai-codex")).toMatchObject({ refresh: "refresh-1" });
  });

  it("reports no auth, not an env key, when the Codex login is missing", async () => {
    const { models, enabled } = await createFactoryModels({ SWF_OPENAI_API_KEY: "sk-billing" }, new FileCredentialStore(storeFile()));
    expect(enabled).toEqual([]);
    expect(models.getProvider("openai-codex")).toBeUndefined();
  });
});
