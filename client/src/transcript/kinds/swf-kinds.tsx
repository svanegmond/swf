import { BRANCH_SEND_KIND, branchesOf } from "../../../../shared/branches.ts";
import { useBranchTree } from "../../conversation-nav.ts";
import { Markdown } from "../../markdown.tsx";
import { store } from "../../store.ts";
import { Icon } from "../../ui.tsx";
import { registerEntryKind } from "../entry-kinds.tsx";
import { textOf } from "../render-shared.tsx";

function BranchSendCard({ id, branch, content }: { id: number; branch: number; content: string }) {
  const tree = useBranchTree();
  const label = tree?.roots.flatMap((root) => [...branchesOf(root)]).find((node) => node.conversationId === branch)?.label;
  return (
    <div className="msg card branch-send" data-tone="success" data-entry={id}>
      <div className="row wrap small">
        <span className="ok-text grow">From {label ?? `branch ${branch}`}</span>
        <button type="button" className="btn sm ghost" onClick={() => store.setActive(branch)}>Open branch</button>
      </div>
      <Markdown source={content} />
    </div>
  );
}

function textField(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function registerSwfEntryKinds(): void {
  registerEntryKind(BRANCH_SEND_KIND, ({ entry }) => {
    const branch = entry.data?.branch;
    if (typeof branch !== "number") return null;
    return <BranchSendCard id={entry.id} branch={branch} content={textOf(entry.model?.[0]?.content)} />;
  });
  registerEntryKind("swf.cron-run", ({ entry }) => {
    const message = entry.model?.[0];
    return (
      <div className="msg user cron" data-entry={entry.id} data-cron-run={entry.data?.requestId}>
        <div className="who"><Icon name="cron" size={12} /> cron · {textField(entry.data?.job)}</div>
        <div className="bubble"><Markdown source={textOf(message?.content)} /></div>
      </div>
    );
  });
  registerEntryKind("swf.cron-report", ({ entry }) => {
    const job = entry.data?.job;
    const message = entry.data?.message;
    const conversationId = entry.data?.conversationId as number | undefined;
    if (typeof job !== "string" || typeof message !== "string") return null;
    return (
      <div className="msg user cron" data-entry={entry.id} data-cron-report={job}>
        <div className="who"><Icon name="cron" size={12} /> cron · {job}</div>
        {conversationId !== undefined && (
          <div className="row wrap small">
            <span className="grow" />
            <button type="button" className="btn sm ghost" onClick={() => store.setActive(conversationId)}>Open</button>
          </div>
        )}
        <div className="bubble"><Markdown source={message} /></div>
      </div>
    );
  });
  registerEntryKind("swf.alert", ({ entry }) => {
    const message = entry.model?.[0];
    return (
      <div className="msg user cron" data-entry={entry.id} data-alert={entry.data?.alertname}>
        <div className="who"><Icon name="warn" size={12} /> alert · {textField(entry.data?.alertname)}{entry.data?.severity ? ` · ${textField(entry.data.severity)}` : ""}</div>
        <div className="bubble"><Markdown source={textOf(message?.content)} /></div>
      </div>
    );
  });
  registerEntryKind("swf.agent-report", ({ entry }) => {
    const message = entry.model?.[0];
    return (
      <div className="msg user cron" data-entry={entry.id} data-agent-report={entry.data?.name}>
        <div className="who"><Icon name="spark" size={12} /> subagent · {textField(entry.data?.name)}</div>
        <div className="bubble"><Markdown source={textOf(message?.content).replace(/^\[subagent [^\]]*\] ?/, "")} /></div>
      </div>
    );
  });
  registerEntryKind("team.delivery", ({ entry }) => {
    const [from = "", ...body] = textOf(entry.model?.[0]?.content).split("\n");
    return (
      <div className="msg user cron" data-entry={entry.id} data-delivery={`${entry.data?.room}/${entry.data?.post}`}>
        <div className="who">{from.replace(/ \[room [^\]]*\]/, "")}</div>
        <div className="bubble"><Markdown source={body.join("\n")} /></div>
      </div>
    );
  });
  registerEntryKind("swf.interrupted", ({ entry }) => <div className="marker" data-entry={entry.id} data-interrupted>— stopped by you —</div>);
  registerEntryKind("swf.alert-resolved", ({ entry }) => <div className="marker" data-entry={entry.id}>alert resolved: {textField(entry.data?.alertname)}</div>);
  registerEntryKind("swf.receipt", ({ entry }) => (
    <div className="marker" data-entry={entry.id} data-receipt={entry.data?.ok ? "ok" : "failed"}>
      receipt {entry.data?.ok ? "posted" : `failed (${textField(entry.data?.error)})`}
    </div>
  ));
  registerEntryKind("swf.cron-skip", ({ entry }) => {
    const streak = typeof entry.data?.streak === "number" ? entry.data.streak : 0;
    const detail = textField(entry.data?.detail);
    return (
      <div className="marker" data-entry={entry.id} data-cron-skip={entry.data?.job}>
        cron · {textField(entry.data?.job)} skipped by its precondition{streak > 1 ? ` ×${streak}` : ""}{detail ? ` — ${detail}` : ""}
      </div>
    );
  });
}
