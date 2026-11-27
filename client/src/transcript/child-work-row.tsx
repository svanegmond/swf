import { useEffect, type ReactNode } from "react";
import { store, useApp, useConv } from "../store.ts";
import { Markdown } from "../markdown.tsx";
import { textOf } from "./render-shared.tsx";

type ChildWorkRowProps = {
  label: string;
  conversationId: number;
  summary?: string;
  /** When omitted, nests a read-only child transcript automatically. */
  children?: ReactNode;
};

function NestedChildTranscript({ conv }: { conv: number }) {
  const { items } = useConv(conv);
  return (
    <div className="transcript nested" data-conv={conv} data-nested="">
      {items.map((item) => {
        if (item.kind !== "entry") return null;
        const entry = item.entry;
        const message = entry.model?.[0];
        if (entry.kind === "pi.user" || entry.kind === "swf.cron-run") {
          return (
            <div className="msg user" data-entry={entry.id} key={entry.id}>
              <div className="bubble"><Markdown source={textOf(message?.content)} /></div>
            </div>
          );
        }
        if (entry.kind === "pi.assistant" && message?.role === "assistant") {
          return (
            <div className="msg assistant" data-entry={entry.id} key={entry.id}>
              <div className="bubble"><Markdown source={textOf(message.content)} /></div>
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}

/** Nested child chrome plus one focus action shared by cron results and subagent tool rows. */
export function ChildWorkRow({ label, conversationId, summary, children }: ChildWorkRowProps) {
  const app = useApp();
  const active = app.activeId === conversationId;
  useEffect(() => store.hold(conversationId), [conversationId]);
  return (
    <div className="subagent" data-conv={conversationId} data-child-work={label}>
      <div className="subagent-label">
        <span>{label}</span>
        {!active && (
          <button type="button" className="btn sm ghost" data-action="open-child-conv" onClick={() => store.setActive(conversationId)}>
            Open ›
          </button>
        )}
      </div>
      {summary !== undefined && summary !== "" && <pre className="tool-output">{summary.length > 6000 ? `…${summary.slice(-6000)}` : summary}</pre>}
      {children ?? <NestedChildTranscript conv={conversationId} />}
    </div>
  );
}
