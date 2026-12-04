import type { ToolSlot } from "@earendil-works/pi-durable";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "../markdown.tsx";
import { useChipPlacements, useOwningRoot } from "../conversation-nav.ts";
import { useRun } from "../run-state.ts";
import { type EntryRecord, store, useConfig, useConv } from "../store.ts";
import { memberOf, useTeam, type Agent } from "../team.ts";
import { AgentTag } from "../TeamPicker.tsx";
import { Icon } from "../ui.tsx";
import { ChildWorkRow } from "./child-work-row.tsx";
import { Disclose, thinkingPreview, toolOutcomeMarks } from "./disclose.tsx";
import { renderEntryKind, type EntryRenderCtx } from "./entry-kinds.tsx";
import { coalesceTranscriptItems, consolidateAssistantBlocks, toolGroupShown } from "./coalesce-assistant.ts";
import {
  formatExitDiag,
  isInstrumentationOnly,
  isToolOnly,
  stripHarnessFooter,
  textOf,
  toolDiagnostics,
  prettyToolOutput,
  toolExtraArgs,
  toolPrimaryText,
  TURN_START_KINDS,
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

const DisclosureStateContext = createContext<{ values: Map<string, boolean>; conv: number } | null>(null);

function ThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Disclose
      open={open}
      onToggle={() => setOpen(!open)}
      label="thinking"
      preview={thinkingPreview(text)}
      className="thinking"
    >
      <pre>{text}</pre>
    </Disclose>
  );
}

function ToolCall({ call, result, slot, nested }: { call: Block; result?: EntryRecord; slot?: ToolSlot; nested: boolean }) {
  const disclosureState = useContext(DisclosureStateContext);
  const disclosureKey = `${disclosureState?.conv ?? 0}:call:${call.id ?? ""}`;
  const [open, setOpen] = useState(disclosureState?.values.get(disclosureKey) ?? false);
  const toggle = () => {
    const next = !open;
    disclosureState?.values.set(disclosureKey, next);
    setOpen(next);
  };
  const message = result?.model?.[0];
  const running = !result;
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
  const mark = running ? "…" : isError ? "✗" : "✓";
  return (
    <Disclose
      open={showBody}
      onToggle={toggle}
      label={
        <>
          <span className={`tool-state${isError ? " error" : ""}`}>{mark}</span>
          <span className="tool-name">{call.name}</span>
        </>
      }
      preview={input !== "" ? input.replace(/\s+/g, " ").trim() : undefined}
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

function ToolGroup({ calls, results, live, nested }: { calls: Block[]; results: Map<string, EntryRecord>; live: Map<string, ToolSlot>; nested: boolean }) {
  const running = calls.some((call) => {
    const id = call.id ?? "";
    return !results.get(id) && live.has(id);
  });
  let ok = 0;
  let bad = 0;
  for (const call of calls) {
    const id = call.id ?? "";
    const result = results.get(id);
    if (!result && live.has(id)) continue;
    if (!result) continue;
    if (toolFailed(result, live.get(id))) bad += 1;
    else ok += 1;
  }
  const failed = bad > 0;
  const disclosureState = useContext(DisclosureStateContext);
  const groupKey = `${disclosureState?.conv ?? 0}:group:${calls[0]?.id ?? "empty"}`;
  const [userOpen, setUserOpen] = useState<boolean | null>(() => disclosureState?.values.get(groupKey) ?? null);
  const shown = toolGroupShown(userOpen);
  const total = calls.reduce((sum, call) => sum + (results.get(call.id ?? "")?.model?.[0]?.durationMs ?? 0), 0);
  const names = [...new Set(calls.map((call) => call.name))];
  const time = !running && total > 0 ? ` · ${(total / 1000).toFixed(1)}s` : "";
  const marks = !running && !shown ? toolOutcomeMarks(ok, bad) : "";
  const namesBit = `${running ? "working · " : ""}${names.join(" · ")}${time}`;
  const groupExit = formatExitDiag(
    calls.map((call) => primaryExitDiag(results.get(call.id ?? ""), live.get(call.id ?? ""))).find((d) => d?.severity === "error")
      ?? calls.map((call) => primaryExitDiag(results.get(call.id ?? ""), live.get(call.id ?? ""))).find((d) => d !== undefined),
  );
  return (
    <Disclose
      open={shown}
      onToggle={() => {
        const next = !shown;
        disclosureState?.values.set(groupKey, next);
        setUserOpen(next);
      }}
      label={
        <>
          <span>{namesBit}</span>
          {marks !== "" && (
            <span className="tool-marks" aria-label={`${ok} ok, ${bad} failed`}>
              {ok > 0 && <span className="ok">{ok + bad === 1 ? "✓" : `✓${ok}`}</span>}
              {ok > 0 && bad > 0 && <span>·</span>}
              {bad > 0 && <span className="bad">{ok + bad === 1 ? "✗" : `✗${bad}`}</span>}
            </span>
          )}
        </>
      }
      trailing={
        !shown && groupExit !== "" ? (
          <span className="tool-exit" data-diag="group" title={groupExit}>
            {groupExit}
          </span>
        ) : undefined
      }
      className={`toolgroup${running ? " running" : ""}${failed ? " error" : ""}`}
    >
      {calls.map((call) => {
        const id = call.id ?? "";
        return <ToolCall key={id} call={call} result={results.get(id)} slot={live.get(id)} nested={nested} />;
      })}
    </Disclose>
  );
}

export function AssistantBlocks({ blocks, results, live, nested }: { blocks: Block[]; results: Map<string, EntryRecord>; live: Map<string, ToolSlot>; nested: boolean }) {
  const out: React.ReactNode[] = [];
  let run: Block[] = [];
  const flush = () => {
    const [first] = run;
    if (first !== undefined) {
      const id = first.id ?? "";
      out.push(
        run.length === 1
          ? <ToolCall key={`c-${id}`} call={first} result={results.get(id)} slot={live.get(id)} nested={nested} />
          : <ToolGroup key={`g-${id}`} calls={run} results={results} live={live} nested={nested} />,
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

export function Who({ speaker, model }: { speaker: Agent | undefined; model?: string }) {
  return (
    <div className="who" data-speaker={speaker?.handle ?? "factory"}>
      <span className="avatar" style={speaker ? { color: speaker.accent } : undefined}><Icon name="spark" size={11} /></span>
      {speaker ? <AgentTag agent={speaker} /> : <span className="eyebrow">factory</span>}
      {model ? <span className="chip tag">{model}</span> : null}
    </div>
  );
}

function Entry(ctx: EntryRenderCtx) {
  return renderEntryKind(ctx.entry.kind, ctx);
}

export function Transcript({ conv, nested = false, editable = false }: { conv: number; nested?: boolean; editable?: boolean }) {
  const { items } = useConv(conv);
  const chipsByEntry = useChipPlacements(conv);
  const owning = useOwningRoot(conv);
  const showSkips = useConfig("ui")?.showCronRuns === true;
  const { live } = useRun(conv);
  const speaker = memberOf(useTeam().agents, owning?.conversationId ?? conv);
  const bottom = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const disclosureState = useRef(new Map<string, boolean>());

  const { results, liveSlots, showWho, lastModel, rows } = useMemo(() => {
    const results = new Map<string, EntryRecord>();
    const showWho = new Map<number, boolean>();
    let lastModel: string | undefined;
    for (const item of items) {
      if (item.kind !== "entry") continue;
      const entry = item.entry as unknown as EntryRecord;
      const message = entry.model?.[0];
      if (entry.kind === "pi.tool-result" && message?.role === "toolResult" && typeof message.toolCallId === "string") results.set(message.toolCallId, entry);
      if (TURN_START_KINDS.has(entry.kind)) {
        lastModel = undefined;
        continue;
      }
      if (entry.kind !== "pi.assistant" || message?.role !== "assistant") continue;
      const model = String(message.model ?? "");
      const failed = message.stopReason === "error" || message.stopReason === "aborted";
      showWho.set(entry.id, failed || lastModel !== model);
      lastModel = model;
    }
    const liveSlots = new Map<string, ToolSlot>();
    for (const slot of live?.tools ?? []) liveSlots.set(slot.callId, slot);
    const rows = coalesceTranscriptItems(items as never, showWho);
    return { results, liveSlots, showWho, lastModel, rows };
  }, [items, live?.tools]);

  const partial = live?.generation?.message;
  const partialBlocks: Block[] = partial?.content ?? [];
  const partialToolOnly = partialBlocks.length > 0 && isToolOnly(partialBlocks);
  const partialInstrumentation = partialBlocks.length > 0 && isInstrumentationOnly(partialBlocks);
  const partialModel = partial?.model !== undefined ? String(partial.model) : lastModel;
  const lastRow = rows.at(-1);
  const absorbPartialIntoRun = partialInstrumentation && lastRow?.kind === "assistant-run";
  const showStreamingWho = !absorbPartialIntoRun && (!partialToolOnly || lastModel !== partialModel);
  const sig = `${items.length}:${partialBlocks.length}:${JSON.stringify(partialBlocks.at(-1)?.text ?? "").length}:${JSON.stringify(live?.tools ?? "").length}`;
  const markSeenAtBottom = () => {
    const newest = items.findLast((item) => item.kind === "entry");
    if (!nested && stick.current && newest?.kind === "entry") store.markConvSeen(conv, newest.entry.id);
  };
  useEffect(() => {
    if (!nested && stick.current) bottom.current?.scrollIntoView({ block: "end" });
    markSeenAtBottom();
  }, [sig, nested]);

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
              {row.showWho && (
                <Who speaker={speaker} model={row.model} />
              )}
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
            <button key={`gap-${(item as { after: number }).after}`} className="load-more" onClick={() => void store.fillGap(conv, item as never)}>
              load more
            </button>
          );
        if (item.kind !== "entry") return null;
        const entry = item.entry as unknown as EntryRecord;
        if (entry.kind === "swf.cron-skip") {
          const next = rows[index + 1];
          const nextEntry =
            next?.kind === "item" && next.item.kind === "entry" ? (next.item.entry as unknown as EntryRecord) : undefined;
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
            showWho={showWho.get(entry.id) ?? true}
            speaker={speaker}
            chipGroup={nested ? undefined : chipsByEntry[entry.id]}
          />
        );
      })}
      {partial && partialBlocks.length > 0 && !absorbPartialIntoRun && (
        <div className={`msg assistant streaming${partialToolOnly ? " tool-only" : ""}`}>
          {showStreamingWho && (
            <Who speaker={speaker} model={partial?.model === undefined ? undefined : String(partial.model)} />
          )}
          <AssistantBlocks blocks={partialBlocks} results={results} live={liveSlots} nested={nested} />
        </div>
      )}
      {live?.run && !partial && (live?.tools?.length ?? 0) === 0 && (
        <div className="msg assistant streaming">
          {lastModel === undefined && (
            <Who speaker={speaker} />
          )}
          <span className="dots dim">working</span>
        </div>
      )}
      <div ref={bottom} />
    </div>
    </DisclosureStateContext.Provider>
  );
}
