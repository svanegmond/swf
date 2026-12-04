import { useState } from "react";
import { Markdown } from "../../markdown.tsx";
import { registerEntryKind, type EntryRenderCtx } from "../entry-kinds.tsx";
import { AssistantBlocks, Who } from "../transcript-view.tsx";
import { isInstrumentationOnly, isToolOnly, textOf, UserPrompt, type Block } from "../render-shared.tsx";

export function registerPiEntryKinds(): void {
  registerEntryKind("pi.user", ({ entry, editable, nested, chipGroup }) => (
    <UserPrompt entry={entry} editable={editable && !nested} chipGroup={nested ? undefined : chipGroup} />
  ));
  registerEntryKind("pi.assistant", ({ entry, results, live, nested, showWho, speaker }) => {
    const message = entry.model?.[0];
    if (message?.role !== "assistant") return null;
    const failed = message.stopReason === "error" || message.stopReason === "aborted";
    const blocks: Block[] = Array.isArray(message.content) ? (message.content as Block[]) : [];
    const hasBlocks = blocks.length > 0;
    if (!hasBlocks && !failed) return null;
    const toolOnly = isToolOnly(blocks) || isInstrumentationOnly(blocks);
    return (
      <div className={`msg assistant${failed ? " failed" : ""}${toolOnly ? " tool-only" : ""}`} data-entry={entry.id}>
        {showWho && <Who speaker={speaker} model={message.model} />}
        <AssistantBlocks blocks={blocks} results={results} live={live} nested={nested} />
        {failed && <div className="note">{message.stopReason}: {message.errorMessage ?? "stopped"}</div>}
      </div>
    );
  });
  registerEntryKind("pi.tool-result", () => null);
  registerEntryKind("pi.system", () => null);
  registerEntryKind("pi.compaction", ({ entry }) => <Compaction entry={entry} />);
  registerEntryKind("pi.reset", ({ entry }) => <div className="marker" data-entry={entry.id}>— new session —</div>);
}

function Compaction({ entry }: Pick<EntryRenderCtx, "entry">) {
  const [open, setOpen] = useState(false);
  return (
    <div className="marker compaction" data-entry={entry.id}>
      <button type="button" className="link compaction-label" aria-expanded={open} onClick={() => setOpen(!open)}>
        — context compacted —
      </button>
      {open && <Markdown source={String(entry.data?.summary ?? textOf(entry.model?.[0]?.content))} />}
    </div>
  );
}
