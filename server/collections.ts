import { readdirSync, statSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import type { ConversationId } from "@earendil-works/pi-durable";
import { bool, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import {
  COLLECTION_CAPS,
  CollectionError,
  parseCollection,
  parseCollectionBlock,
  parseGetResult,
  parseListResult,
  substituteItem,
  type Action,
  type Collection,
  type CollectionsPush,
} from "../shared/collections.ts";
import { operation, seatOf, type AgentTask, type Operation, type Operations } from "./operations.ts";
import { SETTLE_MS, watchTree } from "./tree-watch.ts";

/** The built-in operations; a collection may not name `collection_act` as an action's operation (it would call itself). */
const ACT = "collection_act";

/** Never descended into by a `watch` glob. */
const SKIPPED = (name: string) => name.startsWith(".") || name === "node_modules";
const WALK_CAP = 5000;

type Registered = { collection: Collection; owner: string };

type Info = { destructive: boolean };

/** The directory a glob lives in: its segments before the first wildcard, and never its last segment (a file name). */
function staticBase(glob: string): string {
  const segments = glob.split("/");
  const wild = segments.findIndex((part) => /[*?[\]{}!()]/.test(part));
  return segments.slice(0, Math.min(wild === -1 ? segments.length : wild, segments.length - 1)).join("/");
}

/** The registry of collections, the change signal, and the `watch` globs. */
export class Collections {
  readonly #operations: Operations;
  readonly #workspace: string;
  readonly #by = new Map<string, Registered>();
  readonly #pending = new Map<string, { id: string; item?: string }>();
  readonly #listeners = new Set<(push: CollectionsPush) => void>();
  readonly #watchers = new Map<string, { stop(): void }>();
  #timer: NodeJS.Timeout | undefined;
  #started = false;

  constructor(operations: Operations, workspace: string) {
    this.#operations = operations;
    this.#workspace = workspace;
  }

  /**
   * Check a module's declared collections against the operation table and the ones already registered. Throws the first
   * fault, so a bad declaration skips the module like a bad operation does. Returns the step that registers them: call it
   * once the module's own operations are added. `own` are the rows the module is about to add.
   */
  prepare(owner: string, declared: unknown, own: readonly Operation[]): () => void {
    if (!Array.isArray(declared)) throw new CollectionError("collections must be a list");
    const info = (name: string): Info | undefined => {
      const row = own.find((each) => each.name === name);
      return row ? { destructive: row.destructive === true } : this.#operations.info(name);
    };
    const ids = new Set<string>();
    const parsed = declared.map((each, index) => {
      const collection = parseCollection(each, `collections[${index}]`);
      const at = `collection "${collection.id}"`;
      if (ids.has(collection.id) || this.#by.has(collection.id)) throw new CollectionError(`${at}: another collection already has this id`);
      ids.add(collection.id);
      for (const [field, name] of [["list", collection.list], ["get", collection.get]] as const) {
        const row = info(name);
        if (!row) throw new CollectionError(`${at}: ${field} operation ${name} does not exist`);
      }
      for (const action of collection.actions ?? []) {
        const row = info(action.operation);
        if (!row) throw new CollectionError(`${at}: action ${action.id} names operation ${action.operation}, which does not exist`);
        if (action.operation === ACT) throw new CollectionError(`${at}: action ${action.id} may not call ${ACT}`);
        if (row.destructive && action.confirm === undefined) throw new CollectionError(`${at}: action ${action.id} calls ${action.operation}, which is destructive, so it must declare a confirm`);
      }
      for (const glob of collection.watch ?? []) {
        const segments = glob.split("/");
        if (staticBase(glob) === "" && segments.includes("**")) throw new CollectionError(`${at}: watch glob "${glob}" must start with a directory`);
      }
      return collection;
    });
    return () => {
      for (const collection of parsed) {
        this.#by.set(collection.id, { collection, owner });
        if (this.#started) this.#watch(collection);
      }
    };
  }

  /** Tell the browser that a collection, or one item of it, changed. Ids only; batched. */
  changed(id: string, item?: string): void {
    if (!this.#by.has(id)) throw new Error(`no collection ${id}`);
    this.#pending.set(`${id}\n${item ?? ""}`, item === undefined ? { id } : { id, item });
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const changed = [...this.#pending.values()];
      this.#pending.clear();
      for (const listener of this.#listeners) listener({ changed });
    }, SETTLE_MS);
  }

  onChange(listener: (push: CollectionsPush) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  find(id: string): Collection {
    const found = this.#by.get(id);
    if (!found) throw new Error(`no collection ${id}; collections_list shows them`);
    return found.collection;
  }

  rows(): (Collection & { owner?: string })[] {
    return [...this.#by.values()].map(({ collection }) => collection).sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Start watching every declared `watch` glob; collections registered later start when they register. */
  start(): void {
    this.#started = true;
    for (const { collection } of this.#by.values()) this.#watch(collection);
  }

  stop(): void {
    this.#started = false;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const watcher of this.#watchers.values()) watcher.stop();
    this.#watchers.clear();
  }

  #watch(collection: Collection): void {
    const globs = collection.watch;
    if (!globs?.length) return;
    const stats = (): string => {
      const parts: string[] = [];
      let visited = 0;
      const walk = (rel: string, depth: number): void => {
        let entries;
        try {
          entries = readdirSync(join(this.#workspace, rel), { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (++visited > WALK_CAP) return;
          if (SKIPPED(entry.name)) continue;
          const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
          if (entry.isDirectory()) {
            if (depth > 1) walk(path, depth - 1);
          } else if (globs.some((glob) => matchesGlob(path, glob))) {
            try {
              const stat = statSync(join(this.#workspace, path));
              parts.push(`${path}:${stat.size}:${Math.round(stat.mtimeMs)}`);
            } catch {
              // gone between the listing and the stat
            }
          }
        }
      };
      for (const glob of new Set(globs)) {
        const base = staticBase(glob);
        const depth = glob.includes("**") ? Number.POSITIVE_INFINITY : glob.split("/").length - (base === "" ? 0 : base.split("/").length);
        walk(base, depth);
      }
      return [...new Set(parts)].sort().join("|");
    };
    let stamp = stats();
    const emit = (): void => {
      const next = stats();
      if (next === stamp) return;
      stamp = next;
      this.changed(collection.id);
    };
    const watchers = [...new Set(globs.map(staticBase))].map((base) => {
      const depth = globs.some((glob) => staticBase(glob) === base && (glob.includes("**") || glob.split("/").length - (base === "" ? 0 : base.split("/").length) > 1));
      return watchTree(join(this.#workspace, base), { recursive: depth, dirty: () => stats() !== stamp, emit });
    });
    this.#watchers.set(collection.id, { stop: () => watchers.forEach((each) => each.stop()) });
  }
}

/** The calling seat's tool names, for a call made by an agent. */
type SeatCallable = (seat: ConversationId) => Promise<readonly string[]>;

/** The four operations a browser or an agent uses to reach any collection without knowing a module's operation names. */
export function collectionOperations(collections: Collections, operations: Operations, seatCallable: SeatCallable): Operation[] {
  /** Call as the caller: the browser operator may call anything, an agent only what its seat could call itself. */
  const callAsCaller = async (name: string, args: Record<string, unknown>, task: AgentTask | undefined): Promise<unknown> =>
    task === undefined ? operations.callFromBrowser(name, args) : operations.callAs(name, args, task, await seatCallable(seatOf(task)));

  const checked = <T>(value: unknown, parse: (value: unknown) => T): T => {
    if (Buffer.byteLength(JSON.stringify(value) ?? "", "utf8") > COLLECTION_CAPS.resultBytes) throw new CollectionError(`result is larger than ${COLLECTION_CAPS.resultBytes / 1024} KB`);
    return parse(value);
  };

  const read = async (collection: Collection, item: string | undefined, task: AgentTask | undefined) =>
    item === undefined
      ? checked(await callAsCaller(collection.list, {}, task), parseListResult)
      : checked(await callAsCaller(collection.get, { item }, task), parseGetResult);

  /** The action the collection declares, or one its list or get header offers; the caller cannot add one. */
  const findAction = async (collection: Collection, actionId: string, item: string | undefined, task: AgentTask | undefined): Promise<Action> => {
    const declared = collection.actions?.find((each) => each.id === actionId);
    if (declared) return declared;
    const result = await read(collection, item, task);
    const offered = result.header?.actions?.find((each) => each.id === actionId);
    if (!offered) throw new Error(`collection ${collection.id} has no action ${actionId}`);
    return offered;
  };

  return [
    operation({
      name: "collections_list",
      replay: "safe",
      description: "The collections the Navigator shows: id, title, icon, owner, the list and get operations, and the declared actions.",
      args: {},
      run: () => collections.rows(),
    }),
    operation({
      name: "collection_read",
      replay: "safe",
      description:
        "Read a collection: its list (cards), or with item its detail (blocks), validated. With source, run one operation for a block's live numbers and return the block.",
      args: {
        id: str({ description: "Collection id from collections_list" }),
        item: opt(str({ description: "A card id: read its detail instead of the list" })),
        source: opt(obj({ operation: str({ description: "An operation" }), args: opt(unknown()) }, { description: "A block's source, to refresh that block alone" })),
      },
      run: async (args, task) => {
        const collection = collections.find(args.id);
        if (args.source === undefined) return read(collection, args.item, task);
        const { operation: name, args: sourceArgs } = args.source;
        const row = operations.info(name);
        if (!row) throw new Error(`unknown operation ${name}`);
        return checked(await callAsCaller(name, (sourceArgs ?? {}) as Record<string, unknown>, task), (value) => parseCollectionBlock(value, "source block"));
      },
    }),
    operation({
      name: "collection_act",
      description:
        "Run one action of a collection, as you: it is refused if you could not call its operation. A destructive operation needs confirmed: true, and only an action that declares a confirm takes it.",
      args: {
        id: str({ description: "Collection id" }),
        action: str({ description: "Action id, declared by the collection or offered by its list or detail header" }),
        item: opt(str({ description: "A card id; replaces $item in the action's arguments" })),
        args: opt(unknown({ description: "Only for an action declared with args: \"free\"" })),
        confirmed: opt(bool({ description: "The question was answered yes" })),
      },
      run: async (args, task) => {
        const collection = collections.find(args.id);
        const action = await findAction(collection, args.action, args.item, task);
        const row = operations.info(action.operation);
        if (!row) throw new Error(`action ${action.id} names operation ${action.operation}, which does not exist`);
        if (action.operation === ACT) throw new Error(`action ${action.id} may not call ${ACT}`);
        if (row.destructive && action.confirm === undefined) throw new Error(`action ${action.id} calls ${action.operation}, which is destructive, but declares no confirm; refused`);
        if (args.confirmed === true && action.confirm === undefined) throw new Error(`action ${action.id} declares no confirm, so it takes no confirmed`);
        if (row.destructive && args.confirmed !== true) throw new Error(`action ${action.id} calls ${action.operation}, which is destructive: ask "${action.confirm}" and call again with confirmed: true`);
        let params: Record<string, unknown>;
        if (action.args === "free") {
          if (args.args !== undefined && (typeof args.args !== "object" || args.args === null || Array.isArray(args.args))) throw new Error("args must be an object");
          params = (args.args ?? {}) as Record<string, unknown>;
        } else {
          if (args.args !== undefined) throw new Error(`action ${action.id} has fixed arguments and takes no args`);
          params = substituteItem(action.args ?? {}, args.item);
        }
        return callAsCaller(action.operation, params, task);
      },
    }),
    operation({
      name: "collection_changed",
      description: "Say that a collection, or one item of it, changed outside its operations, so the Navigator and Detail refetch it.",
      args: {
        id: str({ description: "Collection id" }),
        item: opt(str({ description: "A card id, when only that item changed" })),
      },
      run: (args) => {
        collections.changed(args.id, args.item);
        return { id: args.id, ...(args.item === undefined ? {} : { item: args.item }) };
      },
    }),
  ];
}
