import { useRef, useState } from "react";
import { Markdown } from "../markdown.tsx";
import { stripAttachmentPathLines } from "../../../shared/chat-attachments.ts";
import { BRANCH_SEND_KIND, type ChipGroup } from "../../../shared/branches.ts";
import { type EntryRecord, store, useApp } from "../store.ts";
import { Icon } from "../ui.tsx";
import { splitInvokedSkill } from "../skills.ts";
import { BranchChips } from "./BranchChips.tsx";
import { VisionThumb } from "./VisionThumb.tsx";
import { Floating, MenuList } from "../model/floating.tsx";
import { showCombo } from "../hotkeys.ts";
import { canRewrite, editSendFor, type EditSend } from "./prompt-edit.ts";
export type Block = {
  type: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  text?: string;
  thinking?: string;
  data?: string;
  mimeType?: string;
  [key: string]: unknown;
};

export const TURN_START_KINDS: ReadonlySet<string> = new Set(["pi.user", "pi.reset", "swf.cron-run", "swf.cron-report", BRANCH_SEND_KIND, "swf.alert", "swf.agent-report"]);

const TOOL_PRIMARY = ["command", "cmd", "path", "file_path", "file", "pattern", "query", "url", "content", "oldText", "newText"];

function splitToolArgs(args: unknown): { text: string; shown: ReadonlySet<string> } {
  if (typeof args === "string") return { text: args, shown: new Set() };
  if (!args || typeof args !== "object" || Array.isArray(args)) return { text: "", shown: new Set() };
  const entries = Object.entries(args as Record<string, unknown>).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
  );
  if (entries.length === 0) return { text: "", shown: new Set() };
  const primary = entries.find(([key]) => TOOL_PRIMARY.includes(key));
  if (primary) return { text: primary[1], shown: new Set([primary[0]]) };
  if (entries.length === 1) return { text: entries[0]![1], shown: new Set([entries[0]![0]]) };
  return { text: entries.map(([key, value]) => `${key}: ${value}`).join("\n"), shown: new Set(entries.map(([key]) => key)) };
}

/**
 * Plain text for a tool call. Never JSON. Prefer the primary string field
 * (command, path, …); otherwise one `key: value` line per string field.
 */
export function toolPrimaryText(args: unknown): string {
  return splitToolArgs(args).text;
}

/** Pretty JSON of the argument fields `toolPrimaryText` leaves out (numbers, objects, secondary strings); "" when none. */
export function toolExtraArgs(args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const { shown } = splitToolArgs(args);
  const rest = Object.fromEntries(Object.entries(args as Record<string, unknown>).filter(([key]) => !shown.has(key)));
  return Object.keys(rest).length === 0 ? "" : JSON.stringify(rest, null, 2);
}

/** Tool output that is a JSON object or array, indented; any other text unchanged. */
export function prettyToolOutput(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  try {
    const value: unknown = JSON.parse(trimmed);
    return typeof value === "object" && value !== null ? JSON.stringify(value, null, 2) : text;
  } catch {
    return text;
  }
}

export type ToolDiag = { severity: string; message: string; code?: string };

/** Structured diagnostics from a settled tool-result entry or a live slot. */
export function toolDiagnostics(result?: { data?: unknown }, slot?: { diagnostics?: unknown }): ToolDiag[] {
  const raw = (result?.data as { diagnostics?: unknown } | undefined)?.diagnostics ?? slot?.diagnostics;
  if (!Array.isArray(raw)) return [];
  const out: ToolDiag[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const message = typeof row.message === "string" ? row.message.trim() : "";
    if (message === "") continue;
    const severity = typeof row.severity === "string" && row.severity !== "" ? row.severity : "info";
    const code =
      typeof row.code === "string" || typeof row.code === "number" ? String(row.code) : undefined;
    out.push(code === undefined ? { severity, message } : { severity, message, code });
  }
  return out;
}

/**
 * Compact label for chrome. Drops the redundant "Command exited with code" prose
 * so `exit_code: Command exited with code 1` becomes `exit_code 1`.
 */
export function formatExitDiag(diag: ToolDiag | undefined): string {
  if (diag === undefined) return "";
  const exited = diag.message.match(/^Command exited with code (\d+)\s*$/i);
  if (exited) return diag.code !== undefined ? `${diag.code} ${exited[1]}` : exited[1]!;
  if (diag.code !== undefined) return `${diag.code}: ${diag.message}`;
  return diag.message;
}

/** Drop the harness-appended diagnostics footer so structured diags are not duplicated in the body. */
export function stripHarnessFooter(text: string): string {
  return text.replace(/(?:\n|^)<harness>\n[\s\S]*?\n<\/harness>\s*$/u, "").replace(/\n+$/u, "");
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: Block) => (part.type === "text" ? part.text : part.type === "image" ? "[image]" : "")).join("");
}

/** User bubble text only. Vision parts render as thumbs, not “[image]” in the markdown body. */
export function userPromptText(content: unknown): string {
  if (typeof content === "string") return stripAttachmentPathLines(content);
  if (!Array.isArray(content)) return "";
  return content
    .map((part: Block) => (part.type === "text" ? stripAttachmentPathLines(String(part.text ?? "")) : ""))
    .filter((line) => line !== "")
    .join("\n")
    .trim();
}

export function isToolOnly(blocks: Block[]): boolean {
  if (!blocks.some((block) => block.type === "toolCall")) return false;
  return blocks.every((block) => {
    if (block.type === "toolCall") return true;
    if (block.type === "thinking") return String(block.thinking ?? "").trim() === "";
    if (block.type === "text") return String(block.text ?? "").trim() === "";
    return false;
  });
}

/** Tools and/or thinking only — no user-facing text. Used to fold consecutive agent steps. */
export function isInstrumentationOnly(blocks: Block[]): boolean {
  if (blocks.length === 0) return false;
  let sawToolOrThinking = false;
  for (const block of blocks) {
    if (block.type === "toolCall") {
      sawToolOrThinking = true;
      continue;
    }
    if (block.type === "thinking") {
      if (String(block.thinking ?? "").trim() !== "") sawToolOrThinking = true;
      continue;
    }
    if (block.type === "text") {
      if (String(block.text ?? "").trim() !== "") return false;
      continue;
    }
    return false;
  }
  return sawToolOrThinking;
}

function userVisionThumbs(content: unknown) {
  if (!Array.isArray(content)) return null;
  const images = content.filter((part) => part?.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string");
  if (images.length === 0) return null;
  return (
    <div className="attach-row" data-attach-count={images.length}>
      {images.map((part, index) => (
        <VisionThumb key={index} mimeType={part.mimeType} data={part.data} />
      ))}
    </div>
  );
}

export function UserPrompt({ entry, editable, chipGroup }: { entry: EntryRecord; editable: boolean; chipGroup?: ChipGroup }) {
  const app = useApp();
  const activeId = app.activeId;
  const rewritable = canRewrite(app.team, activeId);
  const [menu, setMenu] = useState(false);
  const sendGroup = useRef<HTMLDivElement>(null);
  const modelContent = entry.model?.[0]?.content;
  const original = userPromptText(modelContent);
  const invoked = splitInvokedSkill(original);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(original);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const chips = chipGroup ? <BranchChips group={chipGroup} activeConversationId={activeId} onSelect={(conversationId) => store.setActive(conversationId)} /> : null;

  if (!editing) {
    return (
      <div className="msg user" data-entry={entry.id}>
        <div className="bubble">
          {userVisionThumbs(modelContent)}
          {invoked ? (
            <>
              <details className="skill-invoked">
                <summary>/{invoked.name}</summary>
                <Markdown source={invoked.body} />
              </details>
              {invoked.rest && <Markdown source={invoked.rest} />}
            </>
          ) : (
            <Markdown source={original} />
          )}
          {editable && (
            <button
              className="btn ghost sm icon-btn prompt-edit"
              title="Edit this prompt"
              aria-label="Edit this prompt"
              onClick={() => {
                setDraft(original);
                setError("");
                setEditing(true);
              }}
            >
              <Icon name="edit" size={16} />
            </button>
          )}
        </div>
        {chips}
      </div>
    );
  }

  const save = async (how: EditSend) => {
    const content = draft.trim();
    if (busy || content === "" || content === original) return;
    setBusy(true);
    setError("");
    setMenu(false);
    try {
      if (how === "rewrite") await store.rewrite({ prompt: entry.id, content });
      else await store.branch({ kind: "edit", prompt: entry.id, conv: activeId, content });
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const unchanged = busy || draft.trim() === "" || draft.trim() === original;
  return (
    <div className="msg user editing" data-entry={entry.id}>
      <div className="bubble edit-box">
        <textarea
          value={draft}
          rows={Math.min(8, Math.max(2, draft.split("\n").length))}
          disabled={busy}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setEditing(false);
            } else {
              const how = editSendFor(event, rewritable);
              if (how === undefined) return;
              event.preventDefault();
              void save(how);
            }
          }}
        />
        {error && <div className="err small">{error}</div>}
        <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
          <button className="btn sm ghost" disabled={busy} onClick={() => setEditing(false)}>
            Cancel
          </button>
          <div ref={sendGroup} className="send-group">
            <button className="btn sm primary" data-action={rewritable ? "edit-rewrite" : "edit-branch"} disabled={unchanged} onClick={() => void save(rewritable ? "rewrite" : "branch")}>
              {busy ? "Sending…" : rewritable ? "Rewrite & send" : "Branch & send"}
            </button>
            {rewritable && (
              <button
                type="button"
                className="btn sm primary send-caret"
                data-action="edit-menu"
                aria-haspopup="menu"
                aria-expanded={menu}
                aria-label="Send another way"
                disabled={unchanged}
                onClick={() => setMenu(!menu)}
              >
                <Icon name="down" size={12} />
              </button>
            )}
          </div>
          {menu && rewritable && (
            <Floating anchor={sendGroup.current} placement="below-end" onClose={() => setMenu(false)} className="chip-menu" label="Send as">
              <MenuList label="Send as">
                <button type="button" role="menuitem" className="menu-item" data-send-as="branch" title="Edit in a new branch; this conversation keeps going" onClick={() => void save("branch")}>
                  <span className="grow">Branch & send</span>
                  <span className="dim small send-chord">{showCombo("Shift+Cmd+Enter").join(" ")}</span>
                </button>
              </MenuList>
            </Floating>
          )}
        </div>
      </div>
      {chips}
    </div>
  );
}
