import { useEffect, useMemo, useRef, useState } from "react";
import { facetCount, filterCatalog, isChatModel, modelMaker } from "../../../shared/catalog-filter.ts";
import { CATALOG_SORTS, DEFAULT_CATALOG_FILTER, type CatalogFilterState, type CatalogRow, type CatalogSort } from "../../../shared/catalog-types.ts";
import { EXPENSE_TIERS, expenseTierLabel } from "../../../shared/expense-tier.ts";
import { keepFocusInside, useRestoreFocus } from "../settings/focus-trap.ts";
import { useApp } from "../store.ts";
import { ago, Icon } from "../ui.tsx";
import { closeBrowse, type BrowseTarget, useBrowseTarget } from "./browse-state.ts";
import { loadCatalog, useCatalog } from "./catalog.ts";
import { Floating, useLayer } from "./floating.tsx";
import { priceShort, shortName, tokens } from "./format.ts";
import { ModelDetail } from "./ModelFacts.tsx";
import { applyModel, savePresetModel, useModelSettings } from "./model-settings.ts";
import { SaveToPreset } from "./SaveToPreset.tsx";

/** Every value the catalog lists, text first, then by how many models list it. */
function modalities(rows: readonly CatalogRow[], pick: (row: CatalogRow) => readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) for (const mod of pick(row)) counts.set(mod, (counts.get(mod) ?? 0) + 1);
  return [...counts.keys()].sort((a, b) => Number(b === "text") - Number(a === "text") || counts.get(b)! - counts.get(a)! || a.localeCompare(b));
}

type FilterOptions = { providers: string[]; makers: string[]; inputs: string[]; outputs: string[] };

function changedFilters(state: CatalogFilterState): number {
  const d = DEFAULT_CATALOG_FILTER;
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((item) => b.includes(item));
  return [
    state.priceTier !== d.priceTier,
    !same(state.inputModalities, d.inputModalities),
    !same(state.outputModalities, d.outputModalities),
    state.toolsOnly !== d.toolsOnly,
    state.reasoningOnly !== d.reasoningOnly,
    state.provider !== d.provider,
    state.maker !== d.maker,
  ].filter(Boolean).length;
}

/** A filter pill with the number of models it gives together with the other filters; dim at zero. */
function Toggle({ on, label, count, filter, onClick }: { on: boolean; label: string; count: number; filter: string; onClick: () => void }) {
  return (
    <button type="button" className={count === 0 && !on ? "toggle-pill empty" : "toggle-pill"} aria-pressed={on} data-filter={filter} data-count={count} onClick={onClick}>
      {label} <span className="toggle-count">{count}</span>
    </button>
  );
}

function FiltersPanel({ anchor, rows, state, options: { providers, makers, inputs, outputs }, onChange, onClose }: { anchor: HTMLElement; rows: CatalogRow[]; state: CatalogFilterState; options: FilterOptions; onChange: (next: Partial<CatalogFilterState>) => void; onClose: () => void }) {
  const flip = (list: string[], item: string) => (list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item]);
  const withOn = (list: string[], item: string) => (list.includes(item) ? list : [...list, item]);
  const count = (change: Partial<CatalogFilterState>) => facetCount(rows, state, change);
  return (
    <Floating anchor={anchor} placement="below-end" onClose={onClose} className="filters" label="Filters">
      <div className="filters-grid">
        <span className="filters-label">Price</span>
        <span className="pills">
          {(["all", ...EXPENSE_TIERS] as const).map((tier) => (
            <Toggle key={tier} filter={`price:${tier}`} on={state.priceTier === tier} label={tier === "all" ? "All" : expenseTierLabel(tier)} count={count({ priceTier: tier })} onClick={() => onChange({ priceTier: tier })} />
          ))}
        </span>
        <span className="filters-label">Input</span>
        <span className="pills">
          {inputs.map((mod) => (
            <Toggle key={mod} filter={`in:${mod}`} on={state.inputModalities.includes(mod)} label={mod} count={count({ inputModalities: withOn(state.inputModalities, mod) })} onClick={() => onChange({ inputModalities: flip(state.inputModalities, mod) })} />
          ))}
        </span>
        <span className="filters-label">Output</span>
        <span className="pills">
          {outputs.map((mod) => (
            <Toggle key={mod} filter={`out:${mod}`} on={state.outputModalities.includes(mod)} label={mod} count={count({ outputModalities: withOn(state.outputModalities, mod) })} onClick={() => onChange({ outputModalities: flip(state.outputModalities, mod) })} />
          ))}
        </span>
        <span className="filters-label">Needs</span>
        <span className="pills">
          <Toggle filter="tools" on={state.toolsOnly} label="Tools" count={count({ toolsOnly: true })} onClick={() => onChange({ toolsOnly: !state.toolsOnly })} />
          <Toggle filter="reasoning" on={state.reasoningOnly} label="Reasoning" count={count({ reasoningOnly: true })} onClick={() => onChange({ reasoningOnly: !state.reasoningOnly })} />
        </span>
        <span className="filters-label">Provider</span>
        <span>
          <select className="select" value={state.provider} onChange={(event) => onChange({ provider: event.target.value })} aria-label="Provider">
            <option value="all">All ({count({ provider: "all" })})</option>
            {providers.map((provider) => (
              <option key={provider} value={provider}>{provider} ({count({ provider })})</option>
            ))}
          </select>
        </span>
        <span className="filters-label">Maker</span>
        <span>
          <select className="select" value={state.maker} onChange={(event) => onChange({ maker: event.target.value })} aria-label="Maker">
            <option value="all">All ({count({ maker: "all" })})</option>
            {makers.map((maker) => (
              <option key={maker} value={maker}>{maker} ({count({ maker })})</option>
            ))}
          </select>
        </span>
      </div>
      <div className="row end">
        <button type="button" className="btn sm ghost" onClick={() => onChange({ ...DEFAULT_CATALOG_FILTER, search: state.search, sort: state.sort })}>Reset</button>
      </div>
    </Floating>
  );
}

function RowActions({ target, row, onSaved }: { target: BrowseTarget; row: CatalogRow; onSaved: (message: string) => void }) {
  const models = useModelSettings();
  const save = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState<"pick" | "new" | null>(null);
  const [error, setError] = useState("");
  if (!models) return null;
  const run = (work: Promise<unknown>, after: () => void) =>
    void work.then(after, (e: Error) => setError(e.message));
  return (
    <div className="row end model-actions">
      {error ? <span className="small err-text grow">{error}</span> : null}
      {target.kind !== "field" && !isChatModel(row) ? (
        <span className="small dim" data-note="not-chat">Not a chat model: it can't be the chat model or a preset.</span>
      ) : target.kind === "active" ? (
        <>
          <button type="button" className="btn sm" data-action="use-now" onClick={() => run(applyModel(models, row, row.ref), closeBrowse)}>Use now</button>
          <button ref={save} type="button" className="btn sm" data-action="save-to-preset" onClick={() => setSaving("pick")}>Save to preset…</button>
        </>
      ) : target.kind === "preset" ? (
        <button type="button" className="btn sm primary" data-action="use-for-preset" onClick={() => run(savePresetModel(models, target.slug, row, row.ref), closeBrowse)}>Use for {target.slug}</button>
      ) : target.kind === "new-preset" ? (
        <button ref={save} type="button" className="btn sm primary" data-action="make-preset" onClick={() => setSaving("new")}>Make preset…</button>
      ) : (
        <button type="button" className="btn sm primary" data-action="use-for-field" onClick={() => { target.onPick(row.ref); closeBrowse(); }}>Use</button>
      )}
      {saving && save.current ? (
        <SaveToPreset
          anchor={save.current}
          row={row}
          modelRef={row.ref}
          models={models}
          startNew={saving === "new"}
          onSaved={(message) => (target.kind === "new-preset" ? closeBrowse() : onSaved(message))}
          onClose={() => setSaving(null)}
        />
      ) : null}
    </div>
  );
}

function ModelRowView({ row, open, target, onToggle }: { row: CatalogRow; open: boolean; target: BrowseTarget; onToggle: () => void }) {
  const [saved, setSaved] = useState("");
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (open) item.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open]);
  return (
    <li ref={item} className={open ? "browse-row open" : "browse-row"} data-model-ref={row.ref}>
      <button type="button" className="browse-summary" aria-expanded={open} onClick={onToggle}>
        <span className="browse-name">
          {shortName(row, row.ref)}
          <span className="dim browse-author">{modelMaker(row)}{row.provider === modelMaker(row) ? "" : ` via ${row.provider}`}</span>
          {isChatModel(row) ? null : <span className="pill" title="Not a chat model">{row.outputModalities.join(", ")}</span>}
          {row.expiresAt ? <span className="browse-warn" title={`Retires ${row.expiresAt}`}><Icon name="warn" size={12} /></span> : null}
        </span>
        <span className="browse-num">{tokens(row.contextLength)}</span>
        <span className="browse-num">{priceShort(row)}</span>
      </button>
      {open ? (
        <div className="browse-body">
          <ModelDetail row={row} />
          {saved ? <div className="small ok-text">{saved}</div> : null}
          <RowActions target={target} row={row} onSaved={setSaved} />
        </div>
      ) : null}
    </li>
  );
}

/** Every provider the factory serves, labelled by the source that answered: router, login, or key. */
function ProviderSources() {
  const providers = useApp().providers;
  if (providers.length === 0) return null;
  return (
    <span className="small dim" data-provider-sources>
      {providers.map((entry) => `${entry.provider} (${entry.source})`).join(" · ")}
    </span>
  );
}

function BrowseModelsModal({ target }: { target: BrowseTarget }) {
  const catalog = useCatalog();
  const [filter, setFilter] = useState<CatalogFilterState>(DEFAULT_CATALOG_FILTER);
  const [open, setOpen] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersButton = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useRestoreFocus(dialog);
  useLayer(closeBrowse);

  const rows = catalog.rows ?? [];
  const shown = useMemo(() => filterCatalog(rows, filter), [rows, filter]);
  const filterOptions = useMemo<FilterOptions>(
    () => ({
      providers: [...new Set(rows.map((row) => row.provider))].sort(),
      makers: [...new Set(rows.map(modelMaker))].sort(),
      inputs: modalities(rows, (row) => row.inputModalities),
      outputs: modalities(rows, (row) => row.outputModalities),
    }),
    [rows],
  );
  const changed = changedFilters(filter);
  const update = (next: Partial<CatalogFilterState>) => setFilter((current) => ({ ...current, ...next }));

  const failed = catalog.rows !== null && (catalog.stale || catalog.error !== null);
  const status = failed
    ? `Last refresh failed${catalog.error ? `: ${catalog.error}` : ""}`
    : catalog.fetchedAt
      ? `Fetched ${ago(Date.parse(catalog.fetchedAt))}`
      : "";

  return (
    <div className="scrim" data-modal="browse-models" onMouseDown={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      closeBrowse();
    }}>
      <div ref={dialog} className="modal browse" role="dialog" aria-label="Browse models" onKeyDown={keepFocusInside}>
        <header className="browse-head">
          <h2>Browse models…</h2>
          <button type="button" className="btn ghost icon-btn" data-action="close-browse" aria-label="Close" onClick={closeBrowse}>
            <Icon name="close" />
          </button>
        </header>
        {target.kind === "preset" ? <div className="browse-banner">Choosing a model for preset <span className="mono">{target.slug}</span></div> : null}
        {target.kind === "new-preset" ? <div className="browse-banner">Choose a model for a new preset</div> : null}
        {target.kind === "field" ? <div className="browse-banner">Choosing a model for {target.label}</div> : null}
        <div className="browse-toolbar">
          <input
            ref={search}
            className="input grow"
            data-field="model-search"
            placeholder="Search models"
            autoFocus
            value={filter.search}
            onChange={(event) => update({ search: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                list.current?.querySelector<HTMLElement>(".browse-summary")?.focus();
              }
            }}
          />
          <select className="select" value={filter.sort} onChange={(event) => update({ sort: event.target.value as CatalogSort })} aria-label="Sort">
            {CATALOG_SORTS.map((sort) => (
              <option key={sort.id} value={sort.id}>{sort.label}</option>
            ))}
          </select>
          <button ref={filtersButton} type="button" className="btn" data-action="filters" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
            Filters{changed > 0 ? ` · ${changed}` : ""} <Icon name="down" size={12} />
          </button>
        </div>
        {filtersOpen && filtersButton.current ? (
          <FiltersPanel anchor={filtersButton.current} rows={rows} state={filter} options={filterOptions} onChange={update} onClose={() => setFiltersOpen(false)} />
        ) : null}
        <ul
          ref={list}
          className="browse-list"
          onKeyDown={(event) => {
            const summaries = [...(list.current?.querySelectorAll<HTMLElement>(".browse-summary") ?? [])];
            const at = summaries.indexOf(document.activeElement as HTMLElement);
            if (at < 0) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const next = at + (event.key === "ArrowDown" ? 1 : -1);
              if (next < 0) search.current?.focus();
              else summaries[Math.min(next, summaries.length - 1)]?.focus();
            } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
              search.current?.focus();
            }
          }}
        >
          <li className="browse-columns" aria-hidden="true">
            <span />
            <span>Context</span>
            <span>$/M in / out</span>
          </li>
          {catalog.rows === null && catalog.error === null ? <li className="browse-empty dim">Loading models…</li> : null}
          {catalog.rows === null && catalog.error !== null ? (
            <li className="browse-empty">
              <div className="err-text">Couldn't load models: {catalog.error}</div>
              <button type="button" className="btn sm" data-action="retry-catalog" disabled={catalog.loading} onClick={() => void loadCatalog()}>
                {catalog.loading ? "Retrying…" : "Retry"}
              </button>
            </li>
          ) : null}
          {catalog.rows !== null && shown.length === 0 ? <li className="browse-empty dim">No models match.</li> : null}
          {shown.map((row) => (
            <ModelRowView key={row.ref} row={row} open={open === row.ref} target={target} onToggle={() => setOpen(open === row.ref ? null : row.ref)} />
          ))}
        </ul>
        <footer className="browse-foot">
          <span className="dim small">{shown.length} of {rows.length}</span>
          <ProviderSources />
          <span className={failed ? "small err-text grow" : "small dim grow"}>{failed ? status : ""}</span>
          <button type="button" className="btn sm ghost" data-action="refresh-catalog" title={status} disabled={catalog.loading} onClick={() => void loadCatalog(true)}>
            <Icon name="refresh" size={13} /> {catalog.loading ? "Refreshing…" : "Refresh"}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** Mounted once at the app root; shows when something calls `openBrowse`. */
export function BrowseModels() {
  const target = useBrowseTarget();
  return target ? <BrowseModelsModal target={target} /> : null;
}
