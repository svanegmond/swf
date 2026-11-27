import { defineExtension, section } from "@earendil-works/pi-durable";
import { bool, int, opt, str } from "@earendil-works/pi-schema";
import {
  PAGES_DRILL_DEFAULT_DEPTH,
  PAGES_DRILL_DEFAULT_LIMIT,
  PAGES_INDEX_DEFAULT_LIMIT,
} from "../../shared/pages-list.ts";
import { operation, type Operations } from "../operations.ts";
import type { PagesService } from "../pages.ts";
import { shippedPrompt } from "../prompt-text.ts";

const path = str({ description: "Page path relative to pages/, such as notes/todo.md. The workspace path pages/notes/todo.md names the same page." });

export function createPagesExtension(pages: PagesService, operations: Operations) {
  return defineExtension({
    name: "pages",
    sections: [section("pages", () => `${shippedPrompt("pages").trim()}\n\nPages directory (absolute): ${JSON.stringify(pages.dir)}.`)],
    tools: operations.add("pages", [
      operation({
        name: "pages_list",
        access: "read",
        description:
          "List markdown pages under pages/. Default: one level of pages and subfolders under path (stat only — use pages_read for body text). For a full stat index (mtime, size), pass index: true. Arbitrary workspace files: workspace_list.",
        replay: "safe",
        args: {
          path: opt(str({ description: "Pages-relative folder to drill into (default: pages root)" })),
          depth: opt(int({ minimum: 1, description: `Subtree depth under path (default ${PAGES_DRILL_DEFAULT_DEPTH})` })),
          index: opt(bool({ description: "Full stat index of every .md under pages/ (large trees: drill first)" })),
          limit: opt(
            int({
              minimum: 1,
              description: `Max rows: drill default ${PAGES_DRILL_DEFAULT_LIMIT}, index default ${PAGES_INDEX_DEFAULT_LIMIT}`,
            }),
          ),
        },
        run: (args) => {
          if (args.index) return pages.index({ limit: args.limit ?? undefined });
          return pages.drill({ path: args.path, depth: args.depth, limit: args.limit ?? undefined });
        },
      }),
      operation({ name: "pages_read", access: "read", description: "Read one page. The .md extension is optional.", replay: "safe", args: { path }, run: (args) => pages.read(args.path) }),
      operation({
        name: "pages_create",
        description: "Create a new markdown page (and its folders). Fails if the page exists. Start the content with a '# Title' heading.",
        args: { path, content: str() },
        run: (args) => pages.create(args.path, args.content),
      }),
      operation({
        name: "pages_update",
        description: "Replace the whole page or append to it with append=true. For a local change, when edit is available, use it on the page's absolute path under the workspace's pages directory, with edits: [{oldText, newText}], preserving all other bytes. Fails if the page does not exist.",
        replay: "safe",
        args: { path, content: str(), append: opt(bool()) },
        run: (args) => pages.update(args.path, args.content, args.append),
      }),
      operation({
        name: "pages_mkdir",
        description: "Create a folder under pages/ (and its parents), for example to keep it ready before filling it. pages_create makes folders on its own when needed.",
        replay: "safe",
        args: { path: str({ description: "Folder path such as notes/2026" }) },
        run: (args) => pages.mkdir(args.path),
      }),
      operation({ name: "pages_delete", description: "Delete a page. Folders left empty are removed.", args: { path }, run: (args) => pages.delete(args.path) }),
    ]),
  });
}