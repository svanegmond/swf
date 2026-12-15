import { createContext, useContext, useState, type ReactNode } from "react";
import { Icon } from "../ui.tsx";

/** Open states of one transcript's disclosures, so a row that remounts (virtualised, or the list re-keyed) keeps what the reader opened. */
export const DisclosureStateContext = createContext<{ values: Map<string, boolean>; conv: number } | null>(null);

/** `[open, toggle]` for the disclosure `key` in the shown transcript; closed unless the reader opened it. */
export function useRememberedOpen(key: string): [boolean, () => void] {
  const state = useContext(DisclosureStateContext);
  const full = `${state?.conv ?? 0}:${key}`;
  const [open, setOpen] = useState(state?.values.get(full) ?? false);
  return [
    open,
    () => {
      state?.values.set(full, !open);
      setOpen(!open);
    },
  ];
}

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

/** The most characters a collapsed head quotes: whole sentences are added until this is passed; one longer first sentence is cut to it. */
const PREVIEW_CHARS = 300;

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

/** The opening sentences of a text on one flowing line, for a collapsed head. */
export function sentencePreview(text: string, cap = PREVIEW_CHARS): string {
  const out: string[] = [];
  let length = 0;
  for (const line of text.split("\n")) {
    for (const { segment } of sentences.segment(line)) {
      const sentence = segment.trim().replace(/\s+/g, " ");
      if (sentence === "") continue;
      if (out.length === 0 && sentence.length > cap) return `${sentence.slice(0, cap - 1)}…`;
      out.push(sentence);
      length += sentence.length + 1;
      if (length >= cap) return out.join(" ");
    }
  }
  return out.join(" ");
}
