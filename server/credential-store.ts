import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import lockfile from "proper-lockfile";
import { CURSOR_PROVIDER_ID } from "./cursor-provider.ts";
import { ANTHROPIC_PROVIDER_ID, CODEX_PROVIDER_ID } from "./models.ts";

export const CREDENTIALS_FILE_ENV = "SWF_CREDENTIALS_FILE";
/** Providers SWF reads and writes in the shared auth file. Every other entry in Pi's auth.json is invisible to SWF. */
export const SHARED_AUTH_PROVIDERS: readonly string[] = [CODEX_PROVIDER_ID, ANTHROPIC_PROVIDER_ID, CURSOR_PROVIDER_ID];

const LOCK_STALE_MS = 30_000;

const inFlight = new Set<Promise<unknown>>();

/**
 * Settles once every FileCredentialStore operation started so far has released its lock. Await it before
 * `process.exit`: exiting while proper-lockfile is between mkdir and registering the lock leaves auth.json.lock
 * behind, and Pi and the next SWF boot wait LOCK_STALE_MS for it.
 */
export async function credentialLocksReleased(): Promise<void> {
  await Promise.allSettled(inFlight);
}

/**
 * Pi's auth.json: `SWF_CREDENTIALS_FILE`, else `$PI_CODING_AGENT_DIR/auth.json`, else `~/.pi/agent/auth.json`.
 * Never inside the workspace, which `/w/` serves. A missing implicit default inside the workspace is
 * ignored; an existing file or an explicit path there is a configuration error.
 */
export function resolveCredentialsPath(env: NodeJS.ProcessEnv, workspace: string): string | undefined {
  const configured = env[CREDENTIALS_FILE_ENV]?.trim();
  if (configured && !isAbsolute(configured)) throw new Error(`${CREDENTIALS_FILE_ENV} must be an absolute path`);
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  const file = resolve(configured || join(agentDir, "auth.json"));
  const rel = relative(resolve(workspace), file);
  if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) {
    if (!configured && !env.PI_CODING_AGENT_DIR?.trim() && !existsSync(file)) return undefined;
    throw new Error(`${CREDENTIALS_FILE_ENV} must be outside SWF_ROOT (${workspace}); /w/ serves that tree`);
  }
  return file;
}

type CredentialFile = Record<string, Credential>;

export const CREDENTIAL_NAME = /^[a-z][a-z0-9_-]{0,40}$/;

/** Secrets a factory keeps by name, such as an MCP header value. Never in settings or the workspace. */
export type NamedCredentials = {
  read(name: string): Promise<string | undefined>;
  write(name: string, value: string): Promise<void>;
};

/**
 * Named credentials in the same auth.json as provider logins, each an `api_key` entry under `swf:<name>`.
 * The file is resolved on each call, so a factory with no credentials file reads nothing and refuses a write.
 */
export function namedCredentials(env: NodeJS.ProcessEnv, workspace: string): NamedCredentials {
  const entry = (name: string) => {
    if (!CREDENTIAL_NAME.test(name)) throw new Error(`${name} is not a credential name`);
    const id = `swf:${name}`;
    const file = resolveCredentialsPath(env, workspace);
    return { id, store: file ? new FileCredentialStore(file, [id]) : undefined };
  };
  return {
    read: async (name) => {
      const { id, store } = entry(name);
      const credential = await store?.read(id);
      return credential?.type === "api_key" ? credential.key : undefined;
    },
    write: async (name, value) => {
      const { id, store } = entry(name);
      if (!store) throw new Error(`no credentials file to store ${name} in; set ${CREDENTIALS_FILE_ENV}`);
      await store.modify(id, async () => ({ type: "api_key", key: value }));
    },
  };
}

/**
 * A view of Pi's auth.json (`{ [providerId]: credential }`) restricted to `providers`. It takes the same
 * proper-lockfile lock on the file that Pi's own AuthStorage takes, so Pi and SWF cannot both refresh a rotating
 * token, and an in-process queue keeps one process's calls ordered. Writes re-read under the lock, keep every
 * other entry untouched, and create the file 0600.
 */
export class FileCredentialStore implements CredentialStore {
  #queue: Promise<unknown> = Promise.resolve();
  readonly path: string;
  readonly #providers: ReadonlySet<string>;
  constructor(path: string, providers: readonly string[] = SHARED_AUTH_PROVIDERS) {
    this.path = path;
    this.#providers = new Set(providers);
  }

  async #load(): Promise<CredentialFile> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      throw new Error(`${this.path} is not valid JSON`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`${this.path} is not a JSON object of provider credentials`);
    }
    return parsed as CredentialFile;
  }

  async #save(data: CredentialFile): Promise<void> {
    const temp = `${this.path}.${process.pid}.tmp`;
    try {
      const handle = await open(temp, "w", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, this.path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    chmodSync(this.path, 0o600);
  }

  async #acquire(signal: AbortSignal | undefined, onCompromised: (error: Error) => void): Promise<() => Promise<void>> {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(this.path, "{}", { mode: 0o600, flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const deadline = Date.now() + LOCK_STALE_MS;
    for (let retry = 0; ; retry++) {
      signal?.throwIfAborted();
      try {
        return await lockfile.lock(this.path, { retries: 0, stale: LOCK_STALE_MS, onCompromised });
      } catch (error) {
        const remaining = deadline - Date.now();
        if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || remaining <= 0) throw error;
        await sleep(Math.min(Math.round(Math.min(10 * 2 ** retry, 1000) * (1 + Math.random())), remaining), undefined, signal ? { signal } : undefined);
      }
    }
  }

  /** Reads never create the file or its directory: a host that never logs in to Codex keeps no auth.json. */
  async #readAll(options: AuthOperationOptions | undefined): Promise<CredentialFile> {
    if (!existsSync(this.path)) return {};
    return this.#serialized(() => this.#load(), options);
  }

  /** `task` gets a check that throws once the lock was lost; call it before writing. */
  #serialized<T>(task: (assertLocked: () => void) => Promise<T>, options: AuthOperationOptions | undefined): Promise<T> {
    const run = this.#queue.catch(() => {}).then(async () => {
      let compromised: Error | undefined;
      const release = await this.#acquire(options?.signal, (error) => {
        compromised = error;
      });
      try {
        return await task(() => {
          if (compromised) throw new Error(`lost the lock on ${this.path}`, { cause: compromised });
        });
      } finally {
        await release().catch(() => {});
      }
    });
    const settled = run.catch(() => {}).then(() => void inFlight.delete(settled));
    inFlight.add(settled);
    this.#queue = settled;
    return run;
  }

  #check(providerId: string): void {
    if (!this.#providers.has(providerId)) throw new Error(`${providerId} is not stored in ${this.path} by SWF`);
  }

  async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted();
    if (!this.#providers.has(providerId)) return undefined;
    return (await this.#readAll(options))[providerId];
  }

  async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    options?.signal?.throwIfAborted();
    return Object.entries(await this.#readAll(options))
      .filter(([providerId]) => this.#providers.has(providerId))
      .map(([providerId, credential]) => ({ providerId, type: credential.type }));
  }

  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    this.#check(providerId);
    return await this.#serialized(async (assertLocked) => {
      const data = await this.#load();
      const next = await fn(data[providerId]);
      if (next === undefined) return data[providerId];
      assertLocked();
      await this.#save({ ...data, [providerId]: next });
      return next;
    }, options);
  }

  async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
    this.#check(providerId);
    return await this.#serialized(async (assertLocked) => {
      const { [providerId]: _removed, ...rest } = await this.#load();
      assertLocked();
      await this.#save(rest);
    }, options);
  }
}
