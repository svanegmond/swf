import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useRef, useState } from "react";
import { allowedEfforts } from "../../../shared/catalog-filter.ts";
import type { ModelPreset, ModelSettings, SeatModel } from "../../../shared/model-config.ts";
import { freePresetSlug } from "../../../shared/preset-slug.ts";
import { openBrowse } from "../model/browse-state.ts";
import { modelLabel, useCatalog } from "../model/catalog.ts";
import { EffortSegments } from "../model/EffortSegments.tsx";
import { Floating, MenuList, usePointerTip } from "../model/floating.tsx";
import { factsLine } from "../model/format.ts";
import { ModelTip } from "../model/ModelFacts.tsx";
import { deletePreset, duplicatePreset, movePreset, presetInUse, renamePreset, seatKeyOf, setPresetEffort, setSeatEffort, setSeatHelpers, setSeatPreset, useModelSettings } from "../model/model-settings.ts";
import { PresetNameField } from "../model/NewPresetPopover.tsx";
import { useConfig } from "../store.ts";
import { agentModel, useTeam, type Agent } from "../team.ts";
import { Card, Icon, SectionHead } from "../ui.tsx";

function useRun() {
  const [error, setError] = useState("");
  const run = (work: Promise<unknown>) => {
    setError("");
    work.catch((e: Error) => setError(e.message));
  };
  return { error, run };
}

/**
 * A model name with the hover card, and with `facts` a second line of context, price, and score. Dim "not in catalog"
 * once the catalog has loaded without it.
 */
function ModelName({ modelRef, effort, facts }: { modelRef: string; effort?: string; facts?: boolean }) {
  const catalog = useCatalog();
  const row = catalog.byRef.get(modelRef);
  const { handlers, tip } = usePointerTip(() => <ModelTip modelRef={modelRef} row={row} effort={effort} />);
  return (
    <span className="model-name" {...handlers}>
      <span className="model-name-main">
        {modelLabel(catalog, modelRef)}
        {catalog.rows !== null && !row ? <span className="dim"> · not in catalog</span> : null}
      </span>
      {facts && row ? <span className="model-facts-line">{factsLine(row)}</span> : null}
      {tip}
    </span>
  );
}

function PresetRow({ preset, isDefault, models, inUse, onError }: { preset: ModelPreset; isDefault: boolean; models: ModelSettings; inUse: boolean; onError: (work: Promise<unknown>) => void }) {
  const catalog = useCatalog();
  const sortable = useSortable({ id: preset.slug });
  const moreButton = useRef<HTMLButtonElement>(null);
  const [layer, setLayer] = useState<"more" | "rename" | "duplicate" | null>(null);
  const efforts = allowedEfforts(catalog.byRef.get(preset.ref));
  const slugs = models.presets.map((entry) => entry.slug);
  const close = () => setLayer(null);
  const act = (work: Promise<unknown>) => {
    close();
    onError(work);
  };
  return (
    <li ref={sortable.setNodeRef} className={sortable.isDragging ? "preset-row dragging" : "preset-row"} data-preset={preset.slug} style={{ transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }}>
      <button type="button" className="drag-handle" data-action="preset-drag" aria-label={`Move ${preset.slug}`} {...sortable.attributes} {...sortable.listeners}>
        <Icon name="grip" size={14} />
      </button>
      <span className="mono preset-slug" title={preset.slug}>
        {preset.slug}
        {isDefault ? <span className="pill" title="A seat that names no preset runs on the first">default</span> : null}
      </span>
      <ModelName modelRef={preset.ref} effort={preset.reasoningEffort} facts />
      <EffortSegments efforts={efforts} current={preset.reasoningEffort} label={`${preset.slug}'s reasoning effort`} onPick={(effort) => onError(setPresetEffort(models, preset.slug, effort))} />
      <button type="button" className="btn sm" data-action="preset-change-model" onClick={() => openBrowse({ kind: "preset", slug: preset.slug })}>Model…</button>
      <button ref={moreButton} type="button" className="btn sm ghost icon-btn" data-action="preset-more" aria-label={`More for ${preset.slug}`} aria-haspopup="menu" aria-expanded={layer === "more"} onClick={() => setLayer(layer === "more" ? null : "more")}>
        ⋯
      </button>
      {layer === "more" && moreButton.current ? (
        <Floating anchor={moreButton.current} placement="below-end" onClose={close} className="flyout" label={`Preset ${preset.slug}`}>
          <MenuList label={`Preset ${preset.slug}`}>
            <button type="button" role="menuitem" className="menu-item" data-action="preset-rename" onClick={() => setLayer("rename")}>Rename…</button>
            <button type="button" role="menuitem" className="menu-item" data-action="preset-duplicate" onClick={() => setLayer("duplicate")}>Duplicate…</button>
            <div className="menu-sep" />
            <button type="button" role="menuitem" className="menu-item danger" data-action="preset-delete" disabled={inUse} title={inUse ? "A seat uses this preset; move the seat to another first" : undefined} onClick={() => act(deletePreset(models, preset.slug))}>
              Delete
            </button>
          </MenuList>
        </Floating>
      ) : null}
      {(layer === "rename" || layer === "duplicate") && moreButton.current ? (
        <Floating anchor={moreButton.current} placement="below-end" onClose={close} className="save-preset" label={layer === "rename" ? "Rename preset" : "Duplicate preset"}>
          {layer === "rename" ? (
            <PresetNameField initial={preset.slug} taken={slugs} allow={preset.slug} action="Rename" onSubmit={(slug) => act(renamePreset(models, preset.slug, slug))} />
          ) : (
            <PresetNameField initial={freePresetSlug(preset.slug, slugs)} taken={slugs} action="Duplicate" onSubmit={(slug) => act(duplicatePreset(models, preset, slug))} />
          )}
        </Floating>
      ) : null}
    </li>
  );
}

/** Presets in the order the composer chip lists them; drag a row's handle (or focus it and use Space and arrows) to reorder. */
function PresetList({ models, inUse, run }: { models: ModelSettings; inUse: (slug: string) => boolean; run: (work: Promise<unknown>) => void }) {
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  // Hold the dropped order until the config push lands, so the row does not snap back for a round trip.
  const [pending, setPending] = useState<ModelPreset[] | null>(null);
  useEffect(() => setPending(null), [models.presets]);
  const presets = pending ?? models.presets;
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const slugs = presets.map((preset) => preset.slug);
    setPending(arrayMove(presets, slugs.indexOf(String(active.id)), slugs.indexOf(String(over.id))));
    run(movePreset(models, String(active.id), String(over.id)).catch((e: Error) => {
      setPending(null);
      throw e;
    }));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis, restrictToParentElement]} onDragEnd={onDragEnd}>
      <SortableContext items={presets.map((preset) => preset.slug)} strategy={verticalListSortingStrategy}>
        <ul className="model-list">
          {presets.map((preset, index) => (
            <PresetRow key={preset.slug} preset={preset} isDefault={index === 0} models={models} inUse={inUse(preset.slug)} onError={run} />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

/** One seat's row: its preset, its effort (an override of the preset's in the accent), and its helpers' preset. */
function SeatRow({ agent, models, lead, run }: { agent: Agent; models: ModelSettings; lead: SeatModel | undefined; run: (work: Promise<unknown>) => void }) {
  const catalog = useCatalog();
  const { preset, reasoningEffort } = agentModel(agent, models, lead);
  const key = seatKeyOf(agent);
  const seat = agent.member ?? lead;
  const overridden = reasoningEffort !== preset.reasoningEffort;
  const first = models.presets[0]!.slug;
  return (
    <li className="seat-row" data-seat={key}>
      <span className="seat-name" title={agent.role}>
        <b>{agent.name}</b> <span className="dim small">{agent.role}</span>
      </span>
      <select className="select" data-field="seat-preset" value={seat?.preset ?? ""} aria-label={`${agent.name} runs on`} onChange={(event) => run(setSeatPreset(key, seat, event.target.value || undefined))}>
        <option value="">default ({first})</option>
        {models.presets.map((entry) => <option key={entry.slug} value={entry.slug}>{entry.slug}</option>)}
      </select>
      <span className="seat-effort">
        <EffortSegments efforts={allowedEfforts(catalog.byRef.get(preset.ref))} current={reasoningEffort} presetEffort={preset.reasoningEffort} label={`${agent.name}'s reasoning effort`} onPick={(effort) => run(setSeatEffort(key, seat, preset, effort))} />
        {overridden ? <span className="small differs" data-note="override">override</span> : null}
      </span>
      <select className="select" data-field="seat-helpers" value={seat?.helpers ?? ""} aria-label={`${agent.name}'s helpers run on`} onChange={(event) => run(setSeatHelpers(key, seat, event.target.value || undefined))}>
        <option value="">same ({preset.slug})</option>
        {models.presets.map((entry) => <option key={entry.slug} value={entry.slug}>{entry.slug}</option>)}
      </select>
    </li>
  );
}

/** Presets, then the seats that run on them. This page is the one editor of seat model fields. */
export function ModelSection() {
  const settings = useConfig("settings");
  const models = useModelSettings();
  const { agents, lead } = useTeam();
  const { error, run } = useRun();
  if (!settings || !models || models.presets.length === 0) return null;
  return (
    <>
      <SectionHead title="Model" />
      <div className="stack">
        <Card
          title="Presets"
          right={
            <button type="button" className="btn sm" data-action="add-preset" onClick={() => openBrowse({ kind: "new-preset" })}>
              <Icon name="plus" size={13} /> New preset from a model…
            </button>
          }
        >
          <PresetList models={models} inUse={(slug) => presetInUse(settings.team, slug)} run={run} />
        </Card>
        <Card title="Seats">
          <p className="dim small">Helpers run on the helpers preset; a cron job without an owner runs as Lead's helper.</p>
          <ul className="model-list seat-list">
            <li className="seat-row seat-head dim small" aria-hidden="true">
              <span>Seat</span>
              <span>Preset</span>
              <span>Effort</span>
              <span>Helpers</span>
            </li>
            {agents.map((agent) => (
              <SeatRow key={agent.handle} agent={agent} models={models} lead={lead} run={run} />
            ))}
          </ul>
        </Card>
        {error ? <div className="err">{error}</div> : null}
      </div>
    </>
  );
}
