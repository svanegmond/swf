import type { ReactNode } from "react";
import { Icon } from "../ui.tsx";

/** One disclosure chrome for thinking and tools: twistie always present. */
export function Disclose({
  open,
  onToggle,
  label,
  preview,
  trailing,
  className,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  label: ReactNode;
  preview?: ReactNode;
  trailing?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`disclose${open ? " open" : ""}${className ? ` ${className}` : ""}`} data-open={open ? "true" : "false"}>
      <button type="button" className="disclose-head" onClick={onToggle} aria-expanded={open}>
        <span className={`disclose-twist${open ? " open" : ""}`} aria-hidden>
          <Icon name="chevron" size={12} />
        </span>
        <span className="disclose-label">{label}</span>
        {!open && preview != null && preview !== "" ? <span className="disclose-preview">{preview}</span> : null}
        {trailing != null && trailing !== "" ? <span className="disclose-trailing">{trailing}</span> : null}
      </button>
      {open && children != null ? <div className="disclose-body">{children}</div> : null}
    </div>
  );
}

/** Collapsed strip tally: "✓9 · ✗1". Lone single outcomes stay "✓" / "✗". */
export function toolOutcomeMarks(ok: number, bad: number): string {
  const total = ok + bad;
  const parts: string[] = [];
  if (ok > 0) parts.push(total === 1 ? "✓" : `✓${ok}`);
  if (bad > 0) parts.push(total === 1 ? "✗" : `✗${bad}`);
  return parts.join(" · ");
}

/** Faint one-to-two-line excerpt for a collapsed thinking row. */
export function thinkingPreview(text: string, maxLines = 2, maxChars = 140): string {
  const lines = text
    .trim()
    .split(/\n/)
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => line !== "")
    .slice(0, maxLines);
  if (lines.length === 0) return "";
  let budget = maxChars;
  const out: string[] = [];
  for (const line of lines) {
    if (budget <= 1) break;
    if (line.length <= budget) {
      out.push(line);
      budget -= line.length + 1;
      continue;
    }
    out.push(`${line.slice(0, Math.max(1, budget - 1))}…`);
    break;
  }
  return out.join("\n");
}
