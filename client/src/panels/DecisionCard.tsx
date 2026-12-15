import { useState, type JSX } from "react";
import type { OperatorItem } from "../../../shared/team.ts";
import { store } from "../store.ts";

/** An agent's open decision for the operator: numbered choices and Other. Answering sends the answer into the agent's conversation. */
export function DecisionCard({ item, tag }: { item: OperatorItem; tag: (handle: string) => JSX.Element }) {
  const { question, choices } = item.decision!;
  const [other, setOther] = useState<string | undefined>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const send = async (text: string) => {
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await store.rpc("team_answer", { item: item.id, text });
      setOther(undefined);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="room-post decision" data-decision={item.id} data-author={item.agent}>
      <div className="room-post-head">
        {tag(item.agent)}
        <span className="dim">→</span>
        {tag("operator")}
        <span className="dim small">·</span>
        <span className="decision-label">Decision</span>
      </div>
      <div className="decision-question">{question}</div>
      {other === undefined ? (
        <div className="decision-choices">
          {choices.map((choice, index) => (
            <button key={index} type="button" className="btn sm" data-decision-choice={index + 1} disabled={sending} onClick={() => void send(choice)}>
              <span className="dim">{index + 1}</span>
              {choice}
            </button>
          ))}
          <button type="button" className="btn sm ghost" data-action="decision-other" disabled={sending} onClick={() => setOther("")}>
            + Other
          </button>
        </div>
      ) : (
        <div className="decision-other">
          <textarea
            className="input"
            rows={2}
            autoFocus
            value={other}
            placeholder="Your answer"
            data-field="decision-other"
            onChange={(event) => setOther(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send(other);
              }
              if (event.key === "Escape") setOther(undefined);
            }}
          />
          <button type="button" className="btn sm primary" data-action="decision-send" disabled={!other.trim() || sending} onClick={() => void send(other)}>
            Send
          </button>
          <button type="button" className="btn sm ghost" data-action="decision-cancel" onClick={() => setOther(undefined)}>
            Cancel
          </button>
        </div>
      )}
      {error && <div className="err" data-decision-error>{error}</div>}
    </div>
  );
}
