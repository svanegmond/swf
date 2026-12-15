import { useState } from "react";
import { Markdown } from "../../markdown.tsx";
import { failureSummary } from "../../panels/failure-summary.ts";
import { registerEntryKind, type EntryRenderCtx } from "../entry-kinds.tsx";
import { AssistantBlocks } from "../transcript-view.tsx";
import { isInstrumentationOnly, isToolOnly, textOf, UserPrompt, type Block } from "../render-shared.tsx";

export function registerPiEntryKinds(): void {
  registerEntryKind("pi.user", ({ entry, editable, nested, chipGroup }) => (
    <UserPrompt entry={entry} editable={editable && !nested} chipGroup={nested ? undefined : chipGroup} />
  ));
  registerEntryKind("pi.assistant", ({ entry, results, live, nested, mark }) => {
    if (mark && "hidden" in mark) return null;
    const message = entry.model?.[0];
    if (message?.role !== "assistant") return null;
    const stopped = message.stopReason === "aborted";
    const quiet = mark !== undefined && "quiet" in mark;
    const failed = message.stopReason === "error";
    const blocks: Block[] = Array.isArray(message.content) ? (message.content as Block[]) : [];
    if (blocks.length === 0 && !stopped && !failed) return null;
    if (blocks.length === 0 && quiet) return null;
    const toolOnly = isToolOnly(blocks) || isInstrumentationOnly(blocks);
    return (
      <div className={`msg assistant${failed ? " failed" : ""}${toolOnly ? " tool-only" : ""}`} data-entry={entry.id}>
        <AssistantBlocks blocks={blocks} results={results} live={live} nested={nested} cutOff={stopped || failed} />
        {stopped && !quiet && <div className="note">stopped</div>}
        {failed && <ErrorNote errorMessage={message.errorMessage} count={mark !== undefined && "count" in mark ? mark.count : 1} />}
      </div>
    );
  });
  registerEntryKind("pi.tool-result", () => null);
  registerEntryKind("pi.system", () => null);
  registerEntryKind("pi.compaction", ({ entry }) => <Compaction entry={entry} />);
  registerEntryKind("pi.reset", ({ entry }) => <div className="marker" data-entry={entry.id}>— new session —</div>);
}

/** The provider's reason in brief, as the Run stopped banner words it; the raw body stays in the tooltip. */
function ErrorNote({ errorMessage, count }: { errorMessage?: string; count: number }) {
  const reason = failureSummary(errorMessage ?? "").replace(/^error:\s*/, "");
  return (
    <div className="note" title={errorMessage}>
      {reason === "" ? "error" : `error: ${reason}`}{count > 1 ? ` ×${count}` : ""}
    </div>
  );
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
