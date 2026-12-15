import type { ToolSlot } from "@earendil-works/pi-durable";
import { useEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "../markdown.tsx";
import { useChipPlacements } from "../conversation-nav.ts";
import { useRun } from "../run-state.ts";
import { type EntryRecord, isEntryItem, store, useConfig, useConv } from "../store.ts";
import { callVerbs, toolRunLabels } from "./bash-verbs.ts";
import { ChildWorkRow } from "./child-work-row.tsx";
import { Disclose, DisclosureStateContext, sentencePreview, useRememberedOpen } from "./disclose.tsx";
import { renderEntryKind, type EntryRenderCtx } from "./entry-kinds.tsx";
import { coalesceTranscriptItems, consolidateAssistantBlocks, messageMarks, partialPlan } from "./coalesce-assistant.ts";
import {
  formatExitDiag,
  isToolOnly,
  stripHarnessFooter,
  textOf,
  toolDiagnostics,
  prettyToolOutput,
  toolExtraArgs,
  toolPrimaryText,
  type Block,
  type ToolDiag,
} from "./render-shared.tsx";

function primaryExitDiag(result?: EntryRecord, slot?: { diagnostics?: unknown }): ToolDiag | undefined {
  const diags = toolDiagnostics(result, slot);
  return diags.find((d) => d.severity === "error") ?? diags[0];
}

function toolFailed(result?: EntryRecord, slot?: { diagnostics?: unknown }): boolean {
  if (result?.model?.[0]?.isError === true) return true;
  return primaryExitDiag(result, slot)?.severity === "error";
}

function ThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Disclose
      open={open}
      onToggle={() => setOpen(!open)}
      label="thinking"
      preview={sentencePreview(text)}
      className="thinking"
    >
      <pre>{text}</pre>
    </Disclose>
  );
}

/** `cutOff`: the message holding this call was stopped or failed, so a call with no result never gets one. */
function ToolCall({ call, result, slot, nested, cutOff = false }: { call: Block; result?: EntryRecord; slot?: ToolSlot; nested: boolean; cutOff?: boolean }) {
  const [open, toggle] = useRememberedOpen(`call:${call.id ?? ""}`);
  const message = result?.model?.[0];
  const stopped = !result && cutOff && slot === undefined;
  const running = !result && !stopped;
  const exitDiag = primaryExitDiag(result, slot);
  const exitLabel = formatExitDiag(exitDiag);
  const rawOutput: string = running ? (slot?.output ?? "") : textOf(message?.content);
  const output = prettyToolOutput(exitLabel !== "" ? stripHarnessFooter(rawOutput) : rawOutput);
  const isError = toolFailed(result, slot);
  const input = toolPrimaryText(call.arguments);
  const extraArgs = toolExtraArgs(call.arguments);
  const details = (slot?.details ?? message?.details) as { conversationId?: number; name?: string } | undefined;
  const child: number | undefined = details?.conversationId;
  const showBody = open;
  const showOutput = showBody && output !== "" && child === undefined;
  const mark = running ? "…" : stopped ? "■" : isError ? "✗" : "✓";
  return (
    <Disclose
      open={showBody}
      onToggle={toggle}
      label={
        <>
          <span className={`tool-state${isError ? " error" : ""}`} title={stopped ? "stopped before it ran" : undefined}>{mark}</span>
          <span className="tool-name">{call.name}</span>
        </>
      }
      preview={callVerbs(call)?.join(" · ") ?? (input !== "" ? input.replace(/\s+/g, " ").trim() : undefined)}
      trailing={
        exitLabel !== "" ? (
          <span className="tool-exit" data-diag={exitDiag?.code ?? exitDiag?.severity} title={exitLabel}>
            {exitLabel}
          </span>
        ) : undefined
      }
      className={`tool ${running ? "running" : isError ? "error" : "done"}`}
    >
      {input !== "" && <pre className="tool-input">{input}</pre>}
      {extraArgs !== "" && <pre className="tool-input">{extraArgs}</pre>}
      {showOutput && <pre className="tool-output">{output.length > 6000 ? `…${output.slice(-6000)}` : output}</pre>}
      {child !== undefined && (
        <ChildWorkRow
          label={details?.name ?? "subagent"}
          conversationId={child}
          summary={output !== "" ? output : undefined}
        />
      )}
      {nested && null}
    </Disclose>
  );
}

/** The most distinct tool names a collapsed group quotes; the rest are counted. */
const GROUP_NAMES = 4;

function ToolGroup({ calls, results, live, nested, cutOff }: { calls: Block[]; results: Map<string, EntryRecord>; live: Map<string, ToolSlot>; nested: boolean; cutOff: boolean }) {
  const running = calls.some((call) => {
    const id = call.id ?? "";
    return !results.get(id) && live.has(id);
  });
  // One mark per call, in order: ✓ done, ✗ failed, … running or not started, ■ stopped before it ran (as a lone call).
  const marks = calls.map((call) => {
    const id = call.id ?? "";
    const result = results.get(id);
    if (result) return toolFailed(result, live.get(id)) ? "✗" : "✓";
    return !cutOff || live.has(id) ? "…" : "■";
  });
  const bad = marks.filter((mark) => mark === "✗").length;
  const failed = bad > 0;
  const [shown, toggle] = useRememberedOpen(`group:${calls[0]?.id ?? "empty"}`);
  const total = calls.reduce((sum, call) => sum + (results.get(call.id ?? "")?.model?.[0]?.durationMs ?? 0), 0);
  const time = !running && total > 0 ? `${(total / 1000).toFixed(1)}s` : "";
  const names = toolRunLabels(calls);
  const namesBit = names.length > GROUP_NAMES ? `${names.slice(0, GROUP_NAMES).join(" · ")} · +${names.length - GROUP_NAMES} more` : names.join(" · ");
  const groupExit = formatExitDiag(
    calls.map((call) => primaryExitDiag(results.get(call.id ?? ""), live.get(call.id ?? ""))).find((d) => d?.severity === "error")
      ?? calls.map((call) => primaryExitDiag(results.get(call.id ?? ""), live.get(call.id ?? ""))).find((d) => d !== undefined),
  );
  const showExit = !shown && groupExit !== "";
  return (
    <Disclose
      open={shown}
      onToggle={toggle}
      label={<span title={names.join(" · ")}>{namesBit}</span>}
      trailing={
        <>
          {showExit && (
            <span className="tool-exit" data-diag="group" title={groupExit}>
              {groupExit}
            </span>
          )}
          <span className="tool-marks" title={`${calls.length} calls${bad > 0 ? `, ${bad} failed` : ""}`}>
            {marks.map((mark, at) => (
              <span key={at} className={mark === "✗" ? "tool-failed" : undefined}>{mark}</span>
            ))}
          </span>
          {time !== "" && <span className="tool-meta">{time}</span>}
        </>
      }
      className={`toolgroup${running ? " running" : ""}${failed ? " error" : ""}`}
    >
      {calls.map((call) => {
        const id = call.id ?? "";
        return <ToolCall key={id} call={call} result={results.get(id)} slot={live.get(id)} nested={nested} cutOff={cutOff} />;
      })}
    </Disclose>
  );
}

export function AssistantBlocks({ blocks, results, live, nested, cutOff = false }: { blocks: Block[]; results: Map<string, EntryRecord>; live: Map<string, ToolSlot>; nested: boolean; cutOff?: boolean }) {
  const out: React.ReactNode[] = [];
  let run: Block[] = [];
  const flush = () => {
    const [first] = run;
    if (first !== undefined) {
      const id = first.id ?? "";
      out.push(
        run.length === 1
          ? <ToolCall key={`c-${id}`} call={first} result={results.get(id)} slot={live.get(id)} nested={nested} cutOff={cutOff} />
          : <ToolGroup key={`g-${id}`} calls={run} results={results} live={live} nested={nested} cutOff={cutOff} />,
      );
    }
    run = [];
  };
  // Thinking must not split tool groups: merge thinkings and keep tools contiguous.
  consolidateAssistantBlocks(blocks).forEach((block, index) => {
    if (block.type === "toolCall") return void run.push(block);
    flush();
    if (block.type === "text" && String(block.text ?? "").trim()) out.push(<Markdown key={index} source={String(block.text ?? "")} />);
    else if (block.type === "thinking" && String(block.thinking ?? "").trim())
      out.push(<ThinkingBlock key={index} text={String(block.thinking)} />);
  });
  flush();
  return <>{out}</>;
}

function Entry(ctx: EntryRenderCtx) {
  return renderEntryKind(ctx.entry.kind, ctx);
}

export function Transcript({ conv, nested = false, editable = false }: { conv: number; nested?: boolean; editable?: boolean }) {
  const { items } = useConv(conv);
  const chipsByEntry = useChipPlacements(conv);
  const showSkips = useConfig("ui")?.showCronRuns === true;
  const { live } = useRun(conv);
  const bottom = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const disclosureState = useRef(new Map<string, boolean>());

  const { results, liveSlots, rows, marks } = useMemo(() => {
    const results = new Map<string, EntryRecord>();
    for (const item of items) {
      if (!isEntryItem(item)) continue;
      const entry: EntryRecord = item.entry;
      const message = entry.model?.[0];
      if (entry.kind === "pi.tool-result" && message?.role === "toolResult" && typeof message.toolCallId === "string") results.set(message.toolCallId, entry);
    }
    const liveSlots = new Map<string, ToolSlot>();
    for (const slot of live?.tools ?? []) liveSlots.set(slot.callId, slot);
    const rows = coalesceTranscriptItems(items);
    return { results, liveSlots, rows, marks: messageMarks(items) };
  }, [items, live?.tools]);

  const partial = live?.generation?.message;
  const partialBlocks: Block[] = partial?.content ?? [];
  const { absorb: absorbPartialIntoRun, render: showPartial } = partialPlan({
    blocks: partialBlocks,
    lastRowIsRun: rows.at(-1)?.kind === "assistant-run",
  });
  const partialToolOnly = isToolOnly(partialBlocks);
  // The panel resizing under a pinned transcript (a growing composer, a window drag) keeps the newest entry in view.
  useEffect(() => {
    const el = container.current;
    if (!el || nested || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [nested]);
  const sig = `${items.length}:${partialBlocks.length}:${JSON.stringify(partialBlocks.at(-1)?.text ?? "").length}:${JSON.stringify(live?.tools ?? "").length}`;
  const markSeenAtBottom = () => {
    const newest = items.findLast((item) => item.kind === "entry");
    if (!nested && stick.current && newest?.kind === "entry") store.markConvSeen(conv, newest.entry.id);
  };
  // A conversation opens at its newest entry, instantly, on first load and on every switch to it;
  // later appends glide. The view is reused across conversations, so `opened` names the conversation
  // whose entries were last pinned, and a different one starts stuck to the bottom again.
  const opened = useRef<number | null>(null);
  useEffect(() => {
    const opening = opened.current !== conv;
    if (opening) stick.current = true;
    if (!nested && stick.current) {
      bottom.current?.scrollIntoView({ block: "end", behavior: opening ? "instant" : "smooth" });
    }
    if (items.length > 0) opened.current = conv;
    markSeenAtBottom();
  }, [sig, nested, conv]);

  return (
    <DisclosureStateContext.Provider value={{ values: disclosureState.current, conv }}>
      <div
        className={`transcript${nested ? " nested" : ""}`}
      ref={container}
      onScroll={(event) => {
        const el = event.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        markSeenAtBottom();
      }}
    >
      {rows.map((row, index) => {
        if (row.kind === "assistant-run") {
          const streamingTail = absorbPartialIntoRun && index === rows.length - 1 ? partialBlocks : [];
          const blocks = streamingTail.length > 0 ? consolidateAssistantBlocks([...row.blocks, ...streamingTail]) : row.blocks;
          return (
            <div
              key={`run-${conv}-${row.id}`}
              className={`msg assistant tool-only${absorbPartialIntoRun && index === rows.length - 1 ? " streaming" : ""}`}
              data-entry={row.id}
              data-assistant-run={row.entries.length}
            >
              <AssistantBlocks blocks={blocks} results={results} live={liveSlots} nested={nested} />
            </div>
          );
        }
        const item = row.item;
        if (item.kind === "earlier")
          return (
            <button key="earlier" className="load-more" onClick={() => void store.loadEarlier(conv)}>
              load earlier
            </button>
          );
        if (item.kind === "gap")
          return (
            <button key={`gap-${item.after}`} className="load-more" onClick={() => void store.fillGap(conv, item)}>
              load more
            </button>
          );
        if (!isEntryItem(item)) return null;
        const entry: EntryRecord = item.entry;
        if (entry.kind === "swf.cron-skip") {
          const next = rows[index + 1];
          const nextEntry = next?.kind === "item" && isEntryItem(next.item) ? next.item.entry : undefined;
          if (nextEntry?.kind === "swf.cron-skip" && nextEntry.data?.job === entry.data?.job) return null;
          if (!showSkips) return null;
        }
        return (
          <Entry
            key={entry.id}
            entry={entry}
            results={results}
            live={liveSlots}
            nested={nested}
            editable={editable}
            chipGroup={nested ? undefined : chipsByEntry[entry.id]}
            mark={marks.get(entry.id)}
          />
        );
      })}
      {showPartial && (
        <div className={`msg assistant streaming${partialToolOnly ? " tool-only" : ""}`}>
          <AssistantBlocks blocks={partialBlocks} results={results} live={liveSlots} nested={nested} />
        </div>
      )}
      <div ref={bottom} />
    </div>
    </DisclosureStateContext.Provider>
  );
}
