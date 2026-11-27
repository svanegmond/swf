import { int, opt, str } from "@earendil-works/pi-schema";
import { containedGitChanges, readGitDiff } from "./git-workspace.ts";
import { operation, type Operation } from "./operations.ts";
import type { WorkspaceService } from "./workspace.ts";

export function workspaceOperations(workspace: WorkspaceService): Operation[] {
  const path = str({ description: "Path relative to the workspace root" });
  return [
    operation({
      name: "workspace_list",
      access: "read",
      description: "List files and folders under a workspace path. Default path is the workspace root and default depth is one level (immediate children only). Set path to walk a subfolder. When truncated is true, narrow path or depth and list again.",
      args: {
        path: opt(str({ description: "Folder to list, relative to the workspace root. Omit for the root." })),
        depth: opt(int({ minimum: 1, maximum: 32, description: "How many directory levels to include; default 1." })),
      },
      run: (args) => workspace.list(args.path ?? "", { depth: args.depth ?? 1 }),
    }),
    operation({ name: "workspace_read", access: "read", description: "Read one workspace file as the file browser opens it: its text, or a note that it is binary.", args: { path }, run: (args) => workspace.read(args.path) }),
    operation({ name: "workspace_write", description: "Write a text file in the workspace, replacing it if it exists.", args: { path, content: str() }, run: (args) => workspace.write(args.path, args.content) }),
    operation({ name: "workspace_delete", description: "Delete a workspace file, or a folder with everything in it.", args: { path }, run: (args) => workspace.delete(args.path) }),
    operation({
      name: "workspace_upload",
      description: "Write a workspace file from base64 bytes, as the Upload button does.",
      args: { path, bytesBase64: str() },
      run: (args) => workspace.upload(args.path, args.bytesBase64),
    }),
    operation({
      name: "workspace_git_status",
      access: "read",
      description: "List the workspace files git reports as changed.",
      args: {},
      run: () => ({ changes: containedGitChanges(workspace.root, (input) => workspace.resolvePath(input).rel) }),
    }),
    operation({
      name: "workspace_git_diff",
      access: "read",
      description: "Read git's diff of one workspace file.",
      args: { path },
      run: (args) => readGitDiff(workspace.root, workspace.resolvePath(args.path).rel),
    }),
  ];
}
