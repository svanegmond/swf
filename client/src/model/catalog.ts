import { useEffect, useSyncExternalStore } from "react";
import type { CatalogRow } from "../../../shared/catalog-types.ts";
import { store, useApp } from "../store.ts";
import { catalogLabels, shortName } from "./format.ts";

type CatalogState = {
  /** Null until the first successful load. */
  rows: CatalogRow[] | null;
  byRef: ReadonlyMap<string, CatalogRow>;
  /** Each row's display label, from `catalogLabels`; read it through `modelLabel`. */
  labels: ReadonlyMap<string, string>;
  fetchedAt: string | null;
  /** The server's last OpenRouter refresh failed; rows are older data. */
  stale: boolean;
  /** Why the last load or refresh failed, if it did. */
  error: string | null;
  loading: boolean;
};

type CatalogReply = { models: CatalogRow[]; fetchedAt: string | null; stale: boolean; error: string | null; total?: number; truncated?: boolean };

let state: CatalogState = { rows: null, byRef: new Map(), labels: new Map(), fetchedAt: null, stale: false, error: null, loading: false };
const listeners = new Set<() => void>();
let inflight: Promise<void> | undefined;

function set(next: Partial<CatalogState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** One shared copy of `models_catalog` for every model surface. `refresh` asks the server to refetch OpenRouter. */
export function loadCatalog(refresh = false): Promise<void> {
  if (inflight && !refresh) return inflight;
  set({ loading: true });
  const run = store
    .rpc<CatalogReply>("models_catalog", refresh ? { refresh: true, context_wrecker: true } : { context_wrecker: true })
    .then((reply) => set({ rows: reply.models, byRef: new Map(reply.models.map((row) => [row.ref, row])), labels: catalogLabels(reply.models), fetchedAt: reply.fetchedAt, stale: reply.stale, error: reply.error }))
    .catch((error: Error) => set({ error: error.message }))
    .finally(() => {
      if (inflight === run) inflight = undefined;
      set({ loading: false });
    });
  inflight = run;
  return run;
}

/** A model's one display label (see `catalogLabels`); the ref's last segment when the catalog does not list it. */
export function modelLabel(catalog: Pick<CatalogState, "labels">, ref: string): string {
  return catalog.labels.get(ref) ?? shortName(undefined, ref);
}

/** The catalog, loaded once the factory connection is up. */
export function useCatalog(): CatalogState {
  const connected = useApp().connected;
  const snapshot = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
  useEffect(() => {
    if (connected && state.rows === null && !inflight) void loadCatalog();
  }, [connected]);
  return snapshot;
}
