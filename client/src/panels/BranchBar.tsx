import { useRef, useState } from "react";
import type { BranchNode, SendReceipt } from "../../../shared/branches.ts";
import { findBranchInTree, latestAnswer, unseen, useBranchTree } from "../conversation-nav.ts";
import { Floating } from "../model/floating.tsx";
import { store, useApp, useConv } from "../store.ts";
import { Icon } from "../ui.tsx";

type Phase = { kind: "editing" } | { kind: "sending" } | { kind: "sent"; receipt: SendReceipt } | { kind: "failed"; error: string };

export function SendPanel({ branch, onClose }: { branch: BranchNode; onClose: () => void }) {
  const { items } = useConv(branch.conversationId);
  const [draft, setDraft] = useState(() => ({ answer: latestAnswer(items, branch.prompt), note: "", nonce: crypto.getRandomValues(new Uint32Array(4)).join("-") }));
  const [phase, setPhase] = useState<Phase>({ kind: "editing" });
  const locked = phase.kind !== "editing";

  const send = async () => {
    setPhase({ kind: "sending" });
    try {
      setPhase({ kind: "sent", receipt: await store.rpc<SendReceipt>("conversation_send", { conv: branch.conversationId, ...draft }) });
    } catch (caught) {
      setPhase({ kind: "failed", error: caught instanceof Error ? caught.message : String(caught) });
    }
  };

  return (
    <>
      <textarea className="textarea" rows={4} aria-label="Answer" value={draft.answer} readOnly={locked} onChange={(event) => setDraft({ ...draft, answer: event.target.value })} />
      <textarea
        className="textarea"
        rows={2}
        aria-label="Note"
        placeholder="Note (optional)"
        value={draft.note}
        readOnly={locked}
        onChange={(event) => setDraft({ ...draft, note: event.target.value })}
      />
      {phase.kind === "failed" && <div className="err">{phase.error}</div>}
      <div className="row">
        <span className="grow">{phase.kind === "sent" && <span className="chip">{phase.receipt.state}</span>}</span>
        {phase.kind === "sent" ? (
          <button type="button" className="btn" onClick={onClose}>Close</button>
        ) : (
          <>
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            <button type="button" className="btn primary" data-action="send-confirm" disabled={phase.kind === "sending" || draft.answer.trim() === ""} onClick={() => void send()}>
              Send
            </button>
          </>
        )}
      </div>
    </>
  );
}

export function BranchBar() {
  const app = useApp();
  const tree = useBranchTree();
  const sendButton = useRef<HTMLButtonElement>(null);
  const [sending, setSending] = useState(false);
  const located = tree && findBranchInTree(tree, app.activeId);
  if (located === undefined) return null;
  const { branch, source: { label: sourceLabel }, root } = located;
  const backId = root.conversationId === app.rootId ? app.rootId : root.conversationId;
  const backLabel = root.conversationId === app.rootId ? "Lead" : root.label;
  return (
    <div className="bar branch-bar" data-branch-bar={branch.conversationId}>
      <button type="button" className="btn sm ghost" data-action="back-to-lead" onClick={() => store.setActive(backId)}>
        ‹ {backLabel}{unseen(app, backId) && <span className="dot" />}
      </button>
      <span className="page-title">{branch.label}</span>
      <button ref={sendButton} type="button" className="btn sm" data-action="send-to-source" onClick={() => setSending(!sending)}>
        Send to {sourceLabel}…
      </button>
      <button
        type="button"
        className="btn sm ghost icon-btn"
        data-action="archive-conversation"
        title={branch.archived ? "Unarchive branch" : "Archive branch"}
        aria-label={branch.archived ? "Unarchive branch" : "Archive branch"}
        onClick={() => void store.archiveConversation(branch.conversationId, !branch.archived)}
      >
        <Icon name="inbox" size={14} />
      </button>
      {sending && (
        <Floating anchor={sendButton.current} placement="below-end" onClose={() => setSending(false)} className="send-panel stack" label={`Send to ${sourceLabel}`}>
          <SendPanel branch={branch} onClose={() => setSending(false)} />
        </Floating>
      )}
    </div>
  );
}
