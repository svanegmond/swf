import type { Collection as Declared, CollectionBlock, CollectionsPush, GetResult, ListResult, Source } from "../../../shared/collections.ts";
import type { OperationName } from "../../../shared/operation-names.ts";

/** What the browser has learned about the collections: the registry, each list, each open detail, and the glance popover. */
export type Loaded<T> = { readonly value?: T; readonly error?: string };
export type FeedState = {
  /** From `collections_list`; undefined until the first answer. */
  readonly registry: readonly Declared[] | undefined;
  readonly lists: Readonly<Record<string, Loaded<ListResult>>>;
  /** Keyed by `detailKey`: only items something shows (watched) are kept fresh. */
  readonly details: Readonly<Record<string, Loaded<GetResult>>>;
  /** The item a card or table row opened as a glance. */
  readonly popover: { readonly id: string; readonly item: string } | undefined;
};

export type Rpc = (method: OperationName, params?: unknown) => Promise<unknown>;

export const detailKey = (id: string, item: string): string => `${id}/${item}`;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** One action's outcome, shown as a toast: the call's result, or why it failed. */
type ActOutcome = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string };

/** A short line for an action's result: a string as is, an object's `message` or `text`, else "Done". */
function resultLine(result: unknown): string {
  if (typeof result === "string" && result !== "") return result.slice(0, 200);
  if (typeof result === "object" && result !== null) {
    const row = result as Record<string, unknown>;
    for (const key of ["message", "text", "summary"]) if (typeof row[key] === "string" && row[key] !== "") return (row[key] as string).slice(0, 200);
  }
  return "Done";
}

/**
 * The collections feed: loads the registry and every list once, and again when the `collections` push names a collection;
 * keeps watched details fresh the same way. Pure of React and the socket: it only calls `rpc`.
 */
export class CollectionsFeed {
  #state: FeedState = { registry: undefined, lists: {}, details: {}, popover: undefined };
  readonly #listeners = new Set<() => void>();
  readonly #rpc: Rpc;
  readonly #watching = new Map<string, number>();
  /** Per list or detail: the latest request, so a slow older answer never replaces a newer one. */
  readonly #latest = new Map<string, number>();
  #sequence = 0;
  #loadSequence = 0;

  constructor(rpc: Rpc) {
    this.#rpc = rpc;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  getSnapshot = (): FeedState => this.#state;

  #set(patch: Partial<FeedState>) {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** Boot, and again after the server restarts: the registry, then every collection's list. */
  async load(): Promise<void> {
    const mine = ++this.#loadSequence;
    let registry: Declared[];
    try {
      registry = (await this.#rpc("collections_list")) as Declared[];
    } catch (error) {
      if (mine === this.#loadSequence) this.#set({ registry: this.#state.registry ?? [] });
      throw error;
    }
    if (mine !== this.#loadSequence) return;
    const known = new Set(registry.map((each) => each.id));
    const lists = Object.fromEntries(Object.entries(this.#state.lists).filter(([id]) => known.has(id)));
    this.#set({ registry, lists });
    // a detail opened before the socket was up (a reload with #open=collection:...) waits for here
    const watched = [...this.#watching.keys()].map((at) => [at.split("/")[0]!, at.slice(at.indexOf("/") + 1)] as const);
    await Promise.all([...registry.map((each) => this.readList(each.id)), ...watched.filter(([id]) => known.has(id)).map(([id, item]) => this.readDetail(id, item))]);
  }

  async readList(id: string): Promise<void> {
    const key = `list:${id}`;
    const mine = this.#next(key);
    let next: Loaded<ListResult>;
    try {
      next = { value: (await this.#rpc("collection_read", { id })) as ListResult };
    } catch (error) {
      next = { value: this.#state.lists[id]?.value, error: messageOf(error) };
    }
    if (this.#latest.get(key) !== mine) return;
    this.#set({ lists: { ...this.#state.lists, [id]: next } });
  }

  async readDetail(id: string, item: string): Promise<void> {
    const at = detailKey(id, item);
    const key = `detail:${at}`;
    const mine = this.#next(key);
    let next: Loaded<GetResult>;
    try {
      next = { value: (await this.#rpc("collection_read", { id, item })) as GetResult };
    } catch (error) {
      next = { value: this.#state.details[at]?.value, error: messageOf(error) };
    }
    if (this.#latest.get(key) !== mine) return;
    this.#set({ details: { ...this.#state.details, [at]: next } });
  }

  #next(key: string): number {
    const mine = ++this.#sequence;
    this.#latest.set(key, mine);
    return mine;
  }

  /** A view shows this item: fetch it now and keep it fresh until the returned release. */
  watchDetail(id: string, item: string): () => void {
    const at = detailKey(id, item);
    const count = this.#watching.get(at) ?? 0;
    this.#watching.set(at, count + 1);
    // before the first answer from the server the socket may not be up: `load` reads every watched detail once it is
    if (count === 0 && this.#state.registry !== undefined) void this.readDetail(id, item);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.#watching.get(at) ?? 1) - 1;
      if (left > 0) this.#watching.set(at, left);
      else this.#watching.delete(at);
    };
  }

  /** The `collections` push: refetch the lists it names, and the watched details it touches. An unknown id reloads the registry. */
  applyPush(push: CollectionsPush): void {
    const known = new Set(this.#state.registry?.map((each) => each.id));
    if (push.changed.some((change) => !known.has(change.id))) void this.load().catch(() => undefined);
    const lists = new Set<string>();
    for (const change of push.changed) {
      if (!known.has(change.id)) continue;
      lists.add(change.id);
      for (const at of this.#watching.keys()) {
        const [id, ...rest] = at.split("/");
        if (id === change.id && (change.item === undefined || rest.join("/") === change.item)) void this.readDetail(id, rest.join("/"));
      }
    }
    for (const id of lists) void this.readList(id);
  }

  /** The selected collection's changes after an action: its list and every watched detail of it. */
  refresh(id: string): void {
    this.applyPush({ changed: [{ id }] });
  }

  openPopover(id: string, item: string): void {
    this.#set({ popover: { id, item } });
  }

  closePopover(): void {
    if (this.#state.popover) this.#set({ popover: undefined });
  }

  /** Run a declared action through `collection_act` (never the module's operation by name), then refetch. `args` only for an action declared `args: "free"`. Errors come back, not thrown. */
  async act(id: string, action: string, item: string | undefined, confirmed: boolean, args?: Record<string, unknown>): Promise<ActOutcome> {
    try {
      const result = await this.#rpc("collection_act", { id, action, ...(item === undefined ? {} : { item }), ...(args === undefined ? {} : { args }), ...(confirmed ? { confirmed: true } : {}) });
      this.refresh(id);
      return { ok: true, text: resultLine(result) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  }

  /** A block's `source`: call its operation through `collection_read` and return the block it answers with. */
  async readSource(id: string, source: Source): Promise<CollectionBlock> {
    return (await this.#rpc("collection_read", { id, source: { operation: source.operation, ...(source.args === undefined ? {} : { args: source.args }) } })) as CollectionBlock;
  }
}
