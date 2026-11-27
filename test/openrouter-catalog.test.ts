import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { describe, expect, it, vi } from "vitest";
import { CATALOG_TTL_MS, OpenRouterCatalog } from "../server/openrouter-catalog.ts";
import { scheduleCatalogRefresh } from "../server/models.ts";
import { parseModelsJson, registerOpenRouter } from "../server/openrouter-live.ts";

const BODY = { data: [{ id: "org/model-a", name: "A", supported_parameters: ["tools"] }] };
const cacheFile = () => join(mkdtempSync(join(tmpdir(), "or-catalog-")), "state", "openrouter-catalog.json");
const wireDown = () => vi.fn(async (): Promise<unknown> => {
  throw new Error("getaddrinfo ENOTFOUND openrouter.ai");
});

function catalog(file: string, fetchBody: () => Promise<unknown>, now = () => Date.parse("2026-01-01T00:00:00Z"), onUpdate?: () => void) {
  const made = new OpenRouterCatalog({ fetchBody, parse: (body) => parseModelsJson(body).data, cacheFile: file, now, onUpdate });
  made.load();
  return made;
}

describe("OpenRouter catalog cache", () => {
  it("empty cache with the wire down: the read fails loudly, the catalog stays empty and stale, nothing crashes", async () => {
    const fetchBody = wireDown();
    const empty = catalog(cacheFile(), fetchBody);
    await expect(empty.ensure()).rejects.toThrow(/ENOTFOUND/);
    expect(empty.snapshot()).toMatchObject({ wire: [], fetchedAt: null, stale: true, error: expect.stringMatching(/ENOTFOUND/) });
    expect(empty.snapshot().index.size).toBe(0);
  });

  it("the same through pi-ai: refresh reports the error and the provider lists no models", async () => {
    const fetch = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof globalThis.fetch;
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("openrouter", async () => ({ type: "api_key", key: "k" }));
    const models = createModels({ credentials });
    registerOpenRouter(models, { kind: "direct" }, { fetch, cacheFile: cacheFile() });
    const result = await models.refresh({ providers: ["openrouter"] });
    expect(result.errors.get("openrouter")?.message).toMatch(/offline/);
    expect(models.getModels("openrouter")).toEqual([]);
  });

  it("a fetched catalog survives a restart with the wire down", async () => {
    const file = cacheFile();
    const first = catalog(file, async () => BODY);
    await first.ensure();
    const fetchBody = wireDown();
    const restarted = catalog(file, fetchBody);
    const snapshot = await restarted.ensure();
    expect(fetchBody).not.toHaveBeenCalled();
    expect(snapshot.fetchedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(snapshot.index.get("openrouter/org/model-a")?.tools).toBe(true);
  });

  it("past the TTL a reader gets cached data at once; a failed refresh keeps it and marks it stale", async () => {
    const file = cacheFile();
    await catalog(file, async () => BODY).ensure();
    const fetchBody = wireDown();
    const later = catalog(file, fetchBody, () => Date.parse("2026-01-01T00:00:00Z") + CATALOG_TTL_MS + 1);
    const snapshot = await later.ensure();
    expect(snapshot.wire).toHaveLength(1);
    await vi.waitFor(() => expect(later.snapshot().stale).toBe(true));
    expect(fetchBody).toHaveBeenCalledTimes(1);
    expect(later.snapshot().wire).toHaveLength(1);
  });

  it("a successful background refresh replaces the data and calls onUpdate", async () => {
    const file = cacheFile();
    await catalog(file, async () => BODY).ensure();
    const onUpdate = vi.fn();
    const next = { data: [...BODY.data, { id: "org/model-b" }] };
    const clock = () => Date.parse("2026-01-01T00:00:00Z") + CATALOG_TTL_MS + 1;
    const later = catalog(file, async () => next, clock, onUpdate);
    await later.ensure();
    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(later.snapshot().index.has("openrouter/org/model-b")).toBe(true);
    expect(catalog(file, wireDown(), clock).snapshot().wire).toHaveLength(2);
  });

  it("runs one fetch for concurrent refreshes", async () => {
    let release!: () => void;
    const fetchBody = vi.fn(() => new Promise<unknown>((resolve) => (release = () => resolve(BODY))));
    const shared = catalog(cacheFile(), fetchBody);
    const both = Promise.all([shared.refresh(), shared.refresh(), shared.ensure()]);
    release();
    await both;
    expect(fetchBody).toHaveBeenCalledTimes(1);
  });

  it("ignores a cache whose fetchedAt is not a past date, so it revalidates", () => {
    for (const fetchedAt of ["garbage", "2030-01-01T00:00:00Z"]) {
      const file = cacheFile();
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ fetchedAt, body: BODY }));
      expect(catalog(file, wireDown()).snapshot().fetchedAt).toBeNull();
    }
  });

  it("one malformed entry does not empty the catalog", async () => {
    const bad = { data: [...BODY.data, { id: "org/bad", architecture: { input_modalities: 5 }, supported_parameters: "tools" }] };
    const made = catalog(cacheFile(), async () => bad);
    await made.ensure();
    expect(made.snapshot().index.get("openrouter/org/bad")?.inputModalities).toEqual(["text"]);
    expect(made.snapshot().index.size).toBe(2);
  });

  it("a long-running factory re-runs the model refresh (every dynamic provider) every TTL until stopped", () => {
    vi.useFakeTimers();
    try {
      const refresh = vi.fn(async () => ({ aborted: false, errors: new Map() }));
      const stop = scheduleCatalogRefresh({ refresh } as never, 1000);
      vi.advanceTimersByTime(2500);
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(refresh).toHaveBeenCalledWith();
      stop();
      vi.advanceTimersByTime(5000);
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores an unreadable cache file", () => {
    const file = cacheFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{not json");
    expect(catalog(file, wireDown()).snapshot().fetchedAt).toBeNull();
  });
});
