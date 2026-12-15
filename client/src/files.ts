import { isSurfaceFilePath, type WorkspaceEntry } from "../../shared/protocol.ts";
import { store } from "./store.ts";

export function workspaceParentPath(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

export type FileNode = {
  name: string;
  path: string;
  kind: "file" | "dir";
  entry?: WorkspaceEntry;
  children: Map<string, FileNode>;
};

export const isMarkdownPath = (path: string) => path.toLowerCase().endsWith(".md");

export const compareNodes = (a: FileNode, b: FileNode) => Number(a.kind === "file") - Number(b.kind === "file") || a.name.localeCompare(b.name);

export function buildTree(entries: readonly WorkspaceEntry[]): FileNode {
  const root: FileNode = { name: "", path: "", kind: "dir", children: new Map() };
  for (const entry of entries) {
    const parts = entry.path.split("/");
    let node = root;
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join("/");
      let child = node.children.get(part);
      const last = index === parts.length - 1;
      if (!child) node.children.set(part, (child = { name: part, path, kind: last ? entry.kind : "dir", children: new Map() }));
      if (last) {
        child.kind = entry.kind;
        child.entry = entry;
      }
      node = child;
    });
  }
  return root;
}

function filesInOrder(node: FileNode): string[] {
  return [...node.children.values()].sort(compareNodes).flatMap((child) => (child.kind === "dir" ? filesInOrder(child) : [child.path]));
}

/** Pages under pages/ (markdown and surface files), folders-first order, from the unread index (fileMtimes keys). */
export function flatPagePathsFromMtimes(fileMtimes: Record<string, number>): string[] {
  const entries = Object.keys(fileMtimes)
    .filter((path) => path.startsWith("pages/") && (path.toLowerCase().endsWith(".md") || isSurfaceFilePath(path)))
    .map((path) => ({
      path,
      name: path.slice("pages/".length).split("/").pop() ?? path,
      kind: "file" as const,
      size: 0,
    }));
  return filesInOrder(buildTree(entries));
}

const safeName = (name: string) => {
  const base = name.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  if (base === "" || base === "." || base === ".." || base.startsWith("factory.sqlite")) return "";
  return base;
};

const toBase64 = async (file: File) => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(parts.join(""));
};

/** Store bytes at a workspace path. Does not open the file. */
export async function uploadWorkspaceFile(path: string, file: File): Promise<void> {
  await store.rpc("workspace_upload", { path, bytesBase64: await toBase64(file) });
}

/** Upload into `dir` (a workspace folder) or the workspace root when `dir` is empty. */
export async function uploadFiles(files: FileList | File[], dir: string): Promise<void> {
  const list = Array.from(files);
  if (list.length === 0) return;
  let last = "";
  for (const file of list) {
    const name = safeName(file.name);
    if (!name) continue;
    const path = dir ? `${dir}/${name}` : name;
    await store.rpc("workspace_upload", { path, bytesBase64: await toBase64(file) });
    last = path;
  }
  await store.refreshWorkspace(dir);
  if (list.length === 1 && last) store.open({ kind: "file", path: last });
}
