import type { ReactNode } from "react";

/** A handful of inline icons: no icon library. 24x24 grid, stroked. */
const PATHS: Record<string, string | string[]> = {
  // Feather settings: hub + lobed rim, drawn for stroke (not a filled silhouette).
  gear: [
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z",
  ],
  context: "M4 6h16M4 12h10M4 18h16",
  model: "M12 3 3 8l9 5 9-5-9-5ZM3 13l9 5 9-5",
  prompt: "M5 4h14v16H5zM8 9h8M8 13h8M8 17h5",
  tools: "M14.500 6.500a4 4 0 0 0 4.800 4.800L21 13l-8 8-4-4 8-8-2.500-2.500ZM4 20l3-3",
  cron: "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z",
  traces: "M3 17l5-6 4 4 5-8 4 5",
  harness: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM15 16.500h4M17 14.500v4",
  theme: "M12 3a9 9 0 1 0 0 18c1.500 0 2-1 1.500-2s0-2 1.500-2h2a3 3 0 0 0 3-3 9 9 0 0 0-8-11Z",
  nav: "M4 5h16v4H4zM4 12h7v7H4zM14 12h6v3h-6z",
  keys: "M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8",
  agent: "M12 3v3M8 9h8a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3v-4a3 3 0 0 1 3-3ZM9.500 13.500h.01M14.500 13.500h.01",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6 6 18",
  check: "M5 12l5 5 9-10",
  chevron: "M9 6l6 6-6 6",
  down: "M6 9l6 6 6-6",
  // Drag handle: two columns of three dots.
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  play: "M7 5v14l11-7z",
  trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  edit: "M4 20h4L19 9l-4-4L4 16v4Z",
  stop: "M7 7h10v10H7z",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z",
  folder: "M3 6h6l2 2h10v11H3z",
  file: "M6 3h8l4 4v14H6zM14 3v5h5",
  upload: "M12 16V4M8 8l4-4 4 4M5 20h14",
  panel: "M3 5h18v14H3zM9 5v14",
  warn: "M12 4 2.500 20h19L12 4ZM12 10v4M12 17h.01",
  refresh: "M20 11a8 8 0 0 0-14-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14 4l2-2M20 20v-5h-5",
  spark: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2 2-6Z",
  branch: "M6 4v10a4 4 0 0 0 4 4h4M6 8a2 2 0 1 0 0-.01M18 18a2 2 0 1 0 0-.01M6 14a2 2 0 1 0 0-.01",
  tasks: "M4 6h4v4H4zM4 14h4v4H4zM12 8h8M12 16h8",
  inbox: "M4 13l2-8h12l2 8v6H4zM4 13h5l1 3h4l1-3h5",
  bolt: "M13 2 4 14h7l-1 8 9-12h-7l1-8Z",
  // Context shrinks: three bars, shorter toward the bottom.
  compact: "M4 6h16M6.5 12h11M9 18h6",
};

/** A collection's icon: a name from this file, else the declared emoji (or its first character). */
export function CollectionIcon({ name, size }: { name: string; size?: number }) {
  if (Object.hasOwn(PATHS, name)) return <Icon name={name} size={size} />;
  return <span className="icon-emoji" aria-hidden="true" style={size ? { fontSize: size - 2 } : undefined}>{[...name][0] ?? "•"}</span>;
}

export function Icon({ name, size }: { name: string; size?: number }) {
  const raw = PATHS[name] ?? PATHS.spark;
  const paths = Array.isArray(raw) ? raw : [raw];
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" style={size ? { width: size, height: size } : undefined}>
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** The factory's mark: a hand-drawn sawtooth-roof factory in the accent tile, strokes in the on-accent colour. */
export function FactoryMark() {
  return (
    <svg className="logo" viewBox="0 0 24 24" aria-hidden="true">
      <g transform="translate(2.6 2.6) scale(0.78)" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3.1 20.6 L2.9 11.9 L8.3 8.4 L8.2 11.8 L13.5 8.3 L13.4 11.7 L18.7 8.2 L18.8 11.6 L21 11.4 L21.1 20.7 Z" />
        <path d="M5 10.6 L4.9 4.5 L7 4.4 L7.1 9.3" />
        <path d="M9 3.6 C10 2.4 11.3 3.6 12.3 2.3" />
        <path d="M9.9 20.5 L9.8 16.6 L13.2 16.4 L13.3 20.6" />
        <path d="M16.1 15.4 L18.2 15.3" />
        <path d="M5.4 15.5 L7.1 15.6" />
      </g>
    </svg>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <span className="kbd">{children}</span>;
}

export function Switch({ checked, onChange, disabled, ...rest }: { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; [key: `data-${string}`]: unknown }) {
  return <button {...rest} role="switch" aria-checked={checked} disabled={disabled} className="switch" onClick={() => onChange(!checked)} />;
}

export function Segmented<T extends string>({ value, options, onChange, attr, labels }: { value: T; options: readonly T[]; onChange: (next: T) => void; attr: string; labels?: Partial<Record<T, string>> }) {
  return (
    <div className="segmented" role="group">
      {options.map((option) => (
        <button key={option} aria-pressed={value === option} {...{ [attr]: option }} onClick={() => onChange(option)}>
          {labels?.[option] ?? option}
        </button>
      ))}
    </div>
  );
}

export function Card({ title, tag, right, children, locked, ...rest }: { title?: ReactNode; tag?: ReactNode; right?: ReactNode; children?: ReactNode; locked?: boolean; [key: `data-${string}`]: unknown }) {
  return (
    <div {...rest} className={`card${locked ? " locked" : ""}`}>
      {(title || right) && (
        <div className="card-head">
          {title && <h3>{title}</h3>}
          {tag && <span className="chip tag">{tag}</span>}
          <span className="grow" />
          {right}
        </div>
      )}
      {children}
    </div>
  );
}

export function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="section-head">
      <h1>{title}</h1>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

/** "3 min ago" style relative time. */
export function ago(ms: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - ms) / 1000));
  if (seconds < 45) return "just now";
  if (seconds < 3600) {
    const mins = Math.max(1, Math.floor(seconds / 60));
    return `${mins} min ago`;
  }
  if (seconds < 86_400) {
    const hours = Math.max(1, Math.floor(seconds / 3600));
    return `${hours} h ago`;
  }
  const days = Math.max(1, Math.floor(seconds / 86_400));
  return `${days} d ago`;
}
