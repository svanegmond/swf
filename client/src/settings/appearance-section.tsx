import { useState, type CSSProperties } from "react";
import type { UiConfig } from "../../../shared/config-types.ts";
import { THEME_IDS, THEMES } from "../../../shared/themes.ts";
import { TYPEFACE_IDS, TYPEFACES } from "../../../shared/typefaces.ts";
import { store, useConfig } from "../store.ts";
import { Card, Icon, SectionHead, Switch } from "../ui.tsx";
import { DEFAULT_BARS, PIECES, type BarName } from "../bars.tsx";
import { PANEL_LABEL } from "../status-bar.tsx";
import { BAR_LANES, BAR_PIECE_IDS, type BarPieceId } from "../../../shared/ui-ids.ts";
import { setUi, useRpcError, Err } from "./settings-helpers.tsx";

export function ThemeSection() {
  const ui = useConfig("ui");
  const { error, run } = useRpcError();
  return (
    <>
      <SectionHead title="Theme" />
      <div className="stack">
        {THEME_IDS.map((themeName) => {
          const theme = THEMES[themeName];
          return (
            <Card key={themeName} data-theme-row={themeName} title={themeName} tag={ui?.theme === themeName ? "active" : undefined}
              right={
                <span className="row">
                  <span className="swatches theme-card" style={{ display: "flex", gap: 4 }}>
                    {["--bg", "--bg-card", "--accent", "--fg"].map((variable) => <i key={variable} style={{ width: 20, height: 20, borderRadius: 6, border: "1px solid var(--border)", background: theme.vars[variable] ?? "transparent" }} />)}
                  </span>
                  {ui?.theme === themeName ? <span className="chip" data-tone="accent">active</span> : <button className="btn sm primary" data-action="activate-theme" onClick={() => void run(setUi("theme", themeName))}>Activate</button>}
                </span>
              }
            >
              <div className="dim small">{theme.description}</div>
            </Card>
          );
        })}
        <Err text={error} />
      </div>
      <TypefaceSection />
    </>
  );
}

function TypefaceSection() {
  const ui = useConfig("ui");
  const { error, run } = useRpcError();
  const active = ui?.typeface ?? "system";
  return (
    <>
      <SectionHead title="Typeface" />
      <div className="stack">
        {TYPEFACE_IDS.map((typefaceName) => {
          const { description, vars } = TYPEFACES[typefaceName];
          return (
            <Card key={typefaceName} data-typeface-row={typefaceName} title={typefaceName} tag={active === typefaceName ? "active" : undefined}
              right={active === typefaceName ? <span className="chip" data-tone="accent">active</span> : <button className="btn sm primary" data-action="activate-typeface" onClick={() => void run(setUi("typeface", typefaceName))}>Activate</button>}
            >
              <div className="dim small">{description}</div>
              {/* The sample wears the preset's own variables: `--font-prose: var(--font-ui)` must resolve to this preset's --font-ui, not the active one. */}
              <p className="typeface-sample" style={{ ...vars, fontFamily: "var(--font-prose)" } as CSSProperties}>
                The quick brown fox reads the room and answers in a sentence or two. <strong>Bold</strong>, <em>italic</em>, 0123456789.
              </p>
            </Card>
          );
        })}
        <Err text={error} />
      </div>
    </>
  );
}

function BarsEditor({ ui }: { ui: UiConfig }) {
  const bars: Record<BarName, BarPieceId[]> = { ...DEFAULT_BARS, ...(ui.bars ?? {}) };
  const [drag, setDrag] = useState<{ bar: BarName; index: number } | undefined>();
  const [over, setOver] = useState<string>();
  const { error, run } = useRpcError();
  const save = (next: Record<BarName, BarPieceId[]>) => run(setUi("bars", next));
  const move = (from: { bar: BarName; index: number }, to: { bar: BarName; index: number }) => {
    const next = Object.fromEntries(BAR_LANES.map((name) => [name, [...bars[name]]])) as Record<BarName, BarPieceId[]>;
    const [item] = next[from.bar]!.splice(from.index, 1);
    if (!item) return;
    const target = to.bar === from.bar && to.index > from.index ? to.index - 1 : to.index;
    next[to.bar]!.splice(target, 0, item);
    void save(next);
  };
  const used = new Set(BAR_LANES.flatMap((name) => bars[name]!));
  const labels: Record<string, string> = { global: "Global nav", pages: "Crew files", center: "Viewer", agent: "Talk" };
  return (
    <>
      <div className="row" style={{ margin: "22px 0 8px" }}>
        <span className="bar-label grow">Bars</span>
        <button className="btn sm ghost" data-action="reset-bars" onClick={() => void run(store.rpc("config_delete", { domain: "ui", key: "bars" }))}><Icon name="refresh" size={12} /> Reset</button>
      </div>
      <div className="stack">
        {BAR_LANES.map((name) => (
          <div key={name}>
            <div className="row" style={{ marginBottom: 4 }}>
              <span className="bar-label grow">{labels[name]}</span>
              <select className="select" data-field={`bar-add-${name}`} value="" onChange={(event) => { const id = BAR_PIECE_IDS.find((piece) => piece === event.target.value); if (id) void save({ ...bars, [name]: [...bars[name], id] }); }}>
                <option value="">+ Add</option>
                {BAR_PIECE_IDS.filter((id) => id === "spacer" || !used.has(id)).map((id) => <option key={id} value={id}>{PIECES[id].label}</option>)}
              </select>
            </div>
            <div
              className={`barlane${over === name ? " over" : ""}`}
              data-lane={name}
              onDragOver={(event) => { event.preventDefault(); setOver(name); }}
              onDragLeave={() => setOver(undefined)}
              onDrop={(event) => { event.preventDefault(); setOver(undefined); if (drag) move(drag, { bar: name, index: bars[name]!.length }); setDrag(undefined); }}
            >
              {bars[name]!.map((id, index) => (
                <span
                  key={`${id}-${index}`}
                  className={`piece${id === "spacer" ? " spacer" : ""}`}
                  data-piece={id}
                  draggable
                  onDragStart={() => setDrag({ bar: name, index })}
                  onDragEnd={() => setDrag(undefined)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => { event.preventDefault(); event.stopPropagation(); setOver(undefined); if (drag) move(drag, { bar: name, index }); setDrag(undefined); }}
                >
                  {PIECES[id].label}
                  <button className="x" data-move="left" disabled={index === 0} onClick={() => move({ bar: name, index }, { bar: name, index: index - 1 })} title="Move left">‹</button>
                  <button className="x" data-move="right" disabled={index === bars[name]!.length - 1} onClick={() => move({ bar: name, index }, { bar: name, index: index + 2 })} title="Move right">›</button>
                  <button className="x" data-remove={id} onClick={() => void save({ ...bars, [name]: bars[name]!.filter((_, n) => n !== index) })} title="Remove">×</button>
                </span>
              ))}
              {bars[name]!.length === 0 && <span className="dim small">Empty</span>}
            </div>
          </div>
        ))}
      </div>
      <Err text={error} />
    </>
  );
}

function NavBars() {
  const ui = useConfig("ui");
  const [label, setLabel] = useState("");
  const [page, setPage] = useState("");
  const { error, run } = useRpcError();
  if (!ui) return null;
  const nav: { label: string; page: string }[] = ui.nav;
  const setNav = (next: unknown) => run(setUi("nav", next));
  return (
    <>
      <div className="stack">
        <Card title="Title">
          <input key={ui.title} className="input" style={{ marginTop: 8, width: "100%" }} data-field="ui-title" defaultValue={ui.title} onBlur={(event) => event.target.value !== ui.title && void run(setUi("title", event.target.value))} />
        </Card>
        <Card title="Panels">
          <div className="row wrap" style={{ marginTop: 8, gap: 18 }}>
            {(["lists", "agent", "focus"] as const).map((panel) => (
              <label key={panel} className="row"><Switch checked={ui.panels[panel]} data-ui-panel={panel} onChange={(next) => void run(setUi(`panels.${panel}`, next))} /> {PANEL_LABEL[panel]} panel</label>
            ))}
          </div>
        </Card>
        <Card title="Page shortcuts">
          <div className="stack" style={{ marginTop: 8 }}>
            {nav.map((item, index) => (
              <div className="row" key={`${item.label}-${index}`}>
                <span className="chip">{item.label}</span><span className="dim small mono grow">{item.page}</span>
                <button className="btn sm danger" onClick={() => void setNav(nav.filter((_, n) => n !== index))}>Remove</button>
              </div>
            ))}
            <div className="row">
              <input className="input" data-field="nav-label" placeholder="label" value={label} onChange={(event) => setLabel(event.target.value)} style={{ width: 130 }} />
              <input className="input grow" data-field="nav-page" placeholder="pages/…" value={page} onChange={(event) => setPage(event.target.value)} />
              <button className="btn primary" data-action="add-nav" disabled={!label || !page} onClick={() => void setNav([...nav, { label, page }]).then(() => { setLabel(""); setPage(""); })}>Add</button>
            </div>
          </div>
        </Card>
      </div>
      <BarsEditor ui={ui} />
      <Err text={error} />
    </>
  );
}

export function ChromeSection() {
  return (
    <>
      <SectionHead title="Interface" />
      <NavBars />
    </>
  );
}

