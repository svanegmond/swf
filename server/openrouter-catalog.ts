import type { CatalogRow } from "../shared/catalog-types.ts";
import { atomicWriteJson, readJsonFile } from "./fsutil.ts";
import { buildCatalogIndex } from "./openrouter-capability.ts";
import type { OpenRouterWireModel } from "./openrouter-wire.ts";

export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;

/** What the disk cache holds: the raw GET /models body as fetched, and when. */
type CacheFile = { fetchedAt: string; body: unknown };

export type CatalogSnapshot = {
  readonly wire: readonly OpenRouterWireModel[];
  readonly index: ReadonlyMap<string, CatalogRow>;
  /** ISO time of the fetch the wire came from; null before the first one. */
  readonly fetchedAt: string | null;
  /** The last refresh failed; `wire` is older data, or empty. */
  readonly stale: boolean;
  readonly error: string | null;
};

export type OpenRouterCatalogOptions = {
  /** Fetches GET /models and returns the raw JSON body. */
  fetchBody: () => Promise<unknown>;
  /** Parses a raw body into wire entries; throws on a body with the wrong shape. */
  parse: (body: unknown) => readonly OpenRouterWireModel[];
  /** Disk cache of the raw body. Omitted means memory only. */
  cacheFile?: string;
  ttlMs?: number;
  now?: () => number;
  /** Called after a background refresh replaced the data, so model lists derived from it can follow. */
  onUpdate?: () => void;
};

const EMPTY: CatalogSnapshot = { wire: [], index: new Map(), fetchedAt: null, stale: false, error: null };

/**
 * The one OpenRouter model source: live GET /models, cached on disk. Readers get the last good data at once
 * (stale-while-revalidate); at most one fetch runs at a time; a failed fetch keeps the data and marks it stale.
 */
export class OpenRouterCatalog {
  #options: OpenRouterCatalogOptions;
  #snapshot: CatalogSnapshot = EMPTY;
  #inflight: Promise<void> | undefined;

  constructor(options: OpenRouterCatalogOptions) {
    this.#options = options;
  }

  snapshot(): CatalogSnapshot {
    return this.#snapshot;
  }

  /** Load the disk cache. A missing or unreadable cache leaves the catalog empty; it never throws. */
  load(): void {
    const file = this.#options.cacheFile;
    if (!file) return;
    try {
      const cached = readJsonFile(file) as CacheFile | undefined;
      if (cached === undefined) return;
      const at = typeof cached.fetchedAt === "string" ? Date.parse(cached.fetchedAt) : NaN;
      if (Number.isNaN(at) || at > this.#now()) throw new Error(`bad fetchedAt ${String(cached.fetchedAt)}`);
      this.#replace(this.#options.parse(cached.body), cached.fetchedAt);
    } catch (error) {
      console.warn(`[models] ignoring OpenRouter catalog cache ${file}: ${(error as Error).message}`);
    }
  }

  /**
   * Fresh enough data for a reader. Empty: wait for a fetch (throws when it fails). Older than the TTL: return now
   * and refresh in the background.
   */
  async ensure(): Promise<CatalogSnapshot> {
    if (this.#snapshot.fetchedAt === null) {
      await this.refresh();
    } else if (this.#age() > (this.#options.ttlMs ?? CATALOG_TTL_MS)) {
      this.refresh().then(() => this.#options.onUpdate?.(), () => {});
    }
    return this.#snapshot;
  }

  /** Fetch now, joining a fetch already in flight. Rejects when the fetch fails; the old data stays, marked stale. */
  refresh(): Promise<void> {
    this.#inflight ??= this.#fetch().finally(() => {
      this.#inflight = undefined;
    });
    return this.#inflight;
  }

  async #fetch(): Promise<void> {
    try {
      const body = await this.#options.fetchBody();
      const wire = this.#options.parse(body);
      const fetchedAt = new Date(this.#now()).toISOString();
      this.#replace(wire, fetchedAt);
      if (this.#options.cacheFile) atomicWriteJson(this.#options.cacheFile, { fetchedAt, body } satisfies CacheFile);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#snapshot = { ...this.#snapshot, stale: true, error: message };
      console.warn(`[models] OpenRouter catalog refresh failed (${message}); keeping ${this.#snapshot.wire.length} cached models`);
      throw error;
    }
  }

  #replace(wire: readonly OpenRouterWireModel[], fetchedAt: string): void {
    this.#snapshot = { wire, index: buildCatalogIndex(wire), fetchedAt, stale: false, error: null };
  }

  #age(): number {
    return this.#now() - Date.parse(this.#snapshot.fetchedAt!);
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }
}
