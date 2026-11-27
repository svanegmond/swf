import { arr, bool, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { operation, type Operation } from "../operations.ts";
import type { PagesService } from "../pages.ts";
import {
  AGENT_SURFACE_VIEW_ID,
  parseAgentSurfacePush,
  SURFACE_INPUT_KINDS,
  SURFACE_KIND_HELP,
  SURFACE_TONES,
  type AgentSurfacePush,
  type FocusPushSelection,
} from "../../shared/protocol.ts";

const tone = oneOf(SURFACE_TONES);

const blockFields = {
  text: opt(str()),
  rows: opt(arr(obj({ label: str(), value: str() }))),
  markdown: opt(str()),
  label: opt(str()),
  tone: opt(tone),
  detail: opt(str()),
  title: opt(str()),
};

const leaf = obj({
  kind: oneOf(SURFACE_INPUT_KINDS.filter((kind) => kind !== "section")),
  ...blockFields,
});

export type AgentSurfaceDeps = {
  push: (data: AgentSurfacePush) => void;
  pages: PagesService;
  pushFocus: (selection: FocusPushSelection) => void;
};

export function surfaceOperation(deps: AgentSurfaceDeps): Operation {
  const shapes = SURFACE_INPUT_KINDS.map((kind) => SURFACE_KIND_HELP[kind]).join(" or ");
  return operation({
    name: "surface_push",
    description:
      `Push a document to the Agent surface view, or save it as a file under pages/; one call does one of the two. blocks is a list of ${shapes}. ` +
      `tone is ${SURFACE_TONES.join(", ")}. A section's blocks are leaves, not sections. ` +
      "Set focus true to open the Agent surface view, or the saved surface file when path is set. " +
      'Optional path writes a validated document to pages/ as a ".surface.json" file (same unread dot as pages) and does not push it to the Agent surface view. ' +
      "Without path, the document is pushed to the Agent surface view and nothing is written to disk. To do both, call twice: once without path, once with path.",
    args: {
      blocks: arr(obj({
        kind: oneOf(SURFACE_INPUT_KINDS),
        ...blockFields,
        blocks: opt(arr(leaf)),
      })),
      focus: opt(bool({ description: "Open the Agent surface view or the saved file" })),
      path: opt(str({ description: 'Save only, no push to the Agent surface view: a pages path ending in ".surface.json", e.g. hub/today.surface.json. Omit it to push.' })),
    },
    run: (args) => {
      const parsed = parseAgentSurfacePush({ blocks: args.blocks });
      if (!parsed) throw new Error("surface document rejected: a block does not match its kind");
      const focus = args.focus === true;
      if (args.path !== undefined) {
        const saved = deps.pages.writeSurface(args.path, `${JSON.stringify({ blocks: parsed.blocks }, null, 2)}\n`);
        if (focus) deps.pushFocus({ kind: "file", path: saved.workspacePath });
        return { ok: true, path: saved.workspacePath, saved: true, pushed: false, focus };
      }
      deps.push(parsed);
      if (focus) deps.pushFocus({ kind: "view", id: AGENT_SURFACE_VIEW_ID });
      return { ok: true, saved: false, pushed: true, focus };
    },
  });
}
