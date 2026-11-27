import { mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { atomicWrite } from "./fsutil.ts";
import { PathRoot } from "./path-root.ts";

/** The most bytes a module moves in or out of the workspace in one call: Gmail attachments and Drive multipart uploads both stop near here. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

// .swf holds settings (credentials among them) and the factory database; .git holds history. A module never reads or writes them.
const blocked = (segment: string) => segment === ".swf" || segment === ".git" || segment.startsWith("factory.sqlite");

export type HostFiles = {
  maxBytes: number;
  /** Bytes of a workspace file, up to maxBytes. Refuses paths outside the workspace, through symlinks that leave it, and in .swf or .git. */
  read(path: string): { filename: string; content: Buffer };
  /** Write bytes (up to maxBytes) to a workspace path, creating folders. Same path rules as read. */
  write(path: string, content: Buffer): void;
};

export function hostFiles(workspace: string): HostFiles {
  const root = new PathRoot(workspace, { followLinks: true, blocked, outsideLabel: "the workspace" });
  const tooBig = (path: string, size: number) => new Error(`${path} is ${(size / 1024 / 1024).toFixed(1)} MB; the limit is ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  return {
    maxBytes: MAX_FILE_BYTES,
    read(path) {
      const { abs, rel } = root.resolve(path);
      const stat = statSync(abs);
      if (!stat.isFile()) throw new Error(`${rel} is not a file`);
      if (stat.size > MAX_FILE_BYTES) throw tooBig(rel, stat.size);
      return { filename: basename(rel), content: readFileSync(abs) };
    },
    write(path, content) {
      const { abs, rel } = root.resolve(path);
      if (content.length > MAX_FILE_BYTES) throw tooBig(rel, content.length);
      mkdirSync(dirname(abs), { recursive: true });
      atomicWrite(abs, content);
    },
  };
}
