import { BRANCH_SEND_KIND, branchesOf } from "../../../../shared/branches.ts";
import { useBranchTree } from "../../conversation-nav.ts";
import { Markdown } from "../../markdown.tsx";
import { store } from "../../store.ts";
import { Icon } from "../../ui.tsx";
import { ChildWorkRow } from "../child-work-row.tsx";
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
        <div className="who"><Icon name="cron" size={12} /> cron · {entry.data?.job}</div>
        <div className="bubble"><Markdown source={textOf(message?.content)} /></div>
      </div>
    );
  });
  registerEntryKind("swf.cron-result", ({ entry }) => {
    const conversationId = entry.data?.conversationId as number | undefined;
    if (conversationId === undefined) return null;
    return (
      <div className="msg cron-result" data-entry={entry.id} data-cron-result={entry.data?.job}>
        <ChildWorkRow label={`cron · ${entry.data?.job}`} conversationId={conversationId} />
      </div>
    );
  });
  registerEntryKind("swf.alert", ({ entry }) => {
    const message = entry.model?.[0];
    return (
      <div className="msg user cron" data-entry={entry.id} data-alert={entry.data?.alertname}>
        <div className="who"><Icon name="warn" size={12} /> alert · {entry.data?.alertname}{entry.data?.severity ? ` · ${entry.data.severity}` : ""}</div>
        <div className="bubble"><Markdown source={textOf(message?.content)} /></div>
      </div>
    );
  });
  registerEntryKind("swf.agent-report", ({ entry }) => {
    const message = entry.model?.[0];
    return (
      <div className="msg user cron" data-entry={entry.id} data-agent-report={entry.data?.name}>
        <div className="who"><Icon name="spark" size={12} /> subagent · {entry.data?.name}</div>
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
  registerEntryKind("swf.alert-resolved", ({ entry }) => <div className="marker" data-entry={entry.id}>alert resolved: {entry.data?.alertname}</div>);
  registerEntryKind("swf.receipt", ({ entry }) => (
    <div className="marker" data-entry={entry.id} data-receipt={entry.data?.ok ? "ok" : "failed"}>
      receipt {entry.data?.ok ? "posted" : `failed (${entry.data?.error})`}
    </div>
  ));
  registerEntryKind("swf.cron-skip", ({ entry }) => (
    <div className="marker" data-entry={entry.id} data-cron-skip={entry.data?.job}>
      cron · {entry.data?.job} skipped by its precondition{entry.data?.streak > 1 ? ` ×${entry.data.streak}` : ""}{entry.data?.detail ? ` — ${entry.data.detail}` : ""}
    </div>
  ));
}
