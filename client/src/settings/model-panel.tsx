import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { allowedEfforts } from "../../../shared/catalog-filter.ts";
import type { ConfigField } from "../../../shared/config-fields.ts";
import type { Settings } from "../../../shared/config-types.ts";
import { matchPreset, type ModelPreset, type ModelSettings } from "../../../shared/model-config.ts";
import { freePresetSlug } from "../../../shared/preset-slug.ts";
import { openBrowse } from "../model/browse-state.ts";
import { useCatalog } from "../model/catalog.ts";
import { EffortOptions } from "../model/EffortOptions.tsx";
import { Floating, MenuList, usePointerTip } from "../model/floating.tsx";
import { factsLine, shortName } from "../model/format.ts";
import { ModelTip } from "../model/ModelFacts.tsx";
import { deletePreset, duplicatePreset, movePreset, renamePreset, setPresetEffort, setSubagent, useModelSettings } from "../model/model-settings.ts";
import { PresetNameField } from "../model/SaveToPreset.tsx";
import { store, useConfig } from "../store.ts";
import { agentModel, useTeam, type Agent } from "../team.ts";
import { Card, Icon, SectionHead } from "../ui.tsx";
import { valueAtPath } from "./all-settings.ts";

const setSetting = (key: string, value: unknown) => store.rpc("config_set", { domain: "settings", key, value });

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
function ModelName({ modelRef, effort, facts, children }: { modelRef: string; effort?: string; facts?: boolean; children?: ReactNode }) {
  const catalog = useCatalog();
  const row = catalog.byRef.get(modelRef);
  const { handlers, tip } = usePointerTip(() => <ModelTip modelRef={modelRef} row={row} effort={effort} />);
  return (
    <span className="model-name" {...handlers}>
      <span className="model-name-main">
        {shortName(row, modelRef)}
        {children}
        {catalog.rows !== null && !row ? <span className="dim"> · not in catalog</span> : null}
      </span>
      {facts && row ? <span className="model-facts-line">{factsLine(row)}</span> : null}
      {tip}
    </span>
  );
}

function PresetRow({ preset, models, onError }: { preset: ModelPreset; models: ModelSettings; onError: (work: Promise<unknown>) => void }) {
  const catalog = useCatalog();
  const sortable = useSortable({ id: preset.slug });
  const effortButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const [layer, setLayer] = useState<"effort" | "more" | "rename" | "duplicate" | null>(null);
  const efforts = allowedEfforts(catalog.byRef.get(preset.config.ref));
  const slugs = models.presets.map((entry) => entry.slug);
  const inUse = models.subagent === preset.slug;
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
      <span className="mono preset-slug" title={preset.slug}>{preset.slug}</span>
      <ModelName modelRef={preset.config.ref} effort={preset.config.reasoningEffort} facts />
      {efforts.length > 0 ? (
        <button ref={effortButton} type="button" className="btn sm ghost" data-action="preset-effort" aria-haspopup="menu" aria-expanded={layer === "effort"} onClick={() => setLayer(layer === "effort" ? null : "effort")}>
          {preset.config.reasoningEffort} <Icon name="down" size={12} />
        </button>
      ) : (
        <span />
      )}
      <button ref={moreButton} type="button" className="btn sm ghost icon-btn" data-action="preset-more" aria-label={`More for ${preset.slug}`} aria-haspopup="menu" aria-expanded={layer === "more"} onClick={() => setLayer(layer === "more" ? null : "more")}>
        ⋯
      </button>
      {layer === "effort" && effortButton.current ? (
        <Floating anchor={effortButton.current} placement="below-end" onClose={close} className="flyout" label="Reasoning effort">
          <EffortOptions efforts={efforts} current={preset.config.reasoningEffort} onPick={(effort) => act(setPresetEffort(models, preset.slug, effort))} />
        </Floating>
      ) : null}
      {layer === "more" && moreButton.current ? (
        <Floating anchor={moreButton.current} placement="below-end" onClose={close} className="flyout" label={`Preset ${preset.slug}`}>
          <MenuList label={`Preset ${preset.slug}`}>
            <button type="button" role="menuitem" className="menu-item" data-action="preset-change-model" onClick={() => { close(); openBrowse({ kind: "preset", slug: preset.slug }); }}>Change model…</button>
            <button type="button" role="menuitem" className="menu-item" data-action="preset-rename" onClick={() => setLayer("rename")}>Rename…</button>
            <button type="button" role="menuitem" className="menu-item" data-action="preset-duplicate" onClick={() => setLayer("duplicate")}>Duplicate…</button>
            <div className="menu-sep" />
            <button type="button" role="menuitem" className="menu-item danger" data-action="preset-delete" disabled={inUse} title={inUse ? "Used by Subagents; pick another first" : undefined} onClick={() => act(deletePreset(models, preset.slug))}>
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
function PresetList({ models, run }: { models: ModelSettings; run: (work: Promise<unknown>) => void }) {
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
          {presets.map((preset) => (
            <PresetRow key={preset.slug} preset={preset} models={models} onError={run} />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

/** Harness extension model fields (`schema.model` / `schema.modelList`), picked through Browse models…. */
function ExtensionModelFields({ settings, run }: { settings: Settings; run: (work: Promise<unknown>) => void }) {
  const [fields, setFields] = useState<ConfigField[]>([]);
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let active = true;
    setEnabled({});
    store.rpc<{ extensions: { name: string; enabled: boolean }[] }>("harness_list", {})
      .then((data) => { if (active) setEnabled(Object.fromEntries(data.extensions.map((extension) => [extension.name, extension.enabled]))); })
      .catch(() => {});
    return () => { active = false; };
  }, [settings]);
  useEffect(() => {
    store
      .rpc<{ fields: ConfigField[] }>("config_describe", { domain: "settings" })
      .then((desc) => setFields(desc.fields.filter((field) => field.model && field.key.startsWith("extensionSettings."))))
      .catch(() => {});
  }, []);
  const shown = fields.filter((field) => enabled[field.key.split(".")[1]!] === true);
  if (shown.length === 0) return null;
  return (
    <Card title="Extensions">
      <ul className="model-list">
        {shown.map((field) => {
          const raw = valueAtPath(settings, field.key);
          if (field.kind === "list") {
            const refs = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
            return (
              <li key={field.key} className="field-row" data-model-job={field.key}>
                <span className="grow">{field.description}</span>
                {refs.map((ref, index) => (
                  <span key={`${ref}-${index}`} className="field-ref">
                    <ModelName modelRef={ref} />
                    <button type="button" className="btn sm ghost icon-btn" aria-label={`Remove ${ref}`} data-action="remove-model" onClick={() => run(setSetting(field.key, refs.filter((_, item) => item !== index)))}>
                      <Icon name="close" size={12} />
                    </button>
                  </span>
                ))}
                <button type="button" className="btn sm ghost" data-action="add-model" onClick={() => openBrowse({ kind: "field", label: field.description, onPick: (ref) => !refs.includes(ref) && run(setSetting(field.key, [...refs, ref])) })}>
                  Add…
                </button>
              </li>
            );
          }
          const ref = typeof raw === "string" ? raw : "";
          return (
            <li key={field.key} className="field-row" data-model-job={field.key}>
              <span className="grow">{field.description}</span>
              {ref ? <ModelName modelRef={ref} /> : <span className="dim">none</span>}
              <button type="button" className="btn sm ghost" data-action="change-model" onClick={() => openBrowse({ kind: "field", label: field.description, onPick: (next) => run(setSetting(field.key, next)) })}>
                Change…
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** A member runs on a preset, or on Lead's active config when it has none. */
function MemberModelCard({ agent, models, run }: { agent: Agent; models: ModelSettings; run: (work: Promise<unknown>) => void }) {
  const { config } = agentModel(agent, models);
  const key = `team.members.${agent.handle}.preset`;
  return (
    <Card
      title="Chat"
      data-model-job="chat"
      right={
        <select className="select" data-field="member-preset" value={agent.member?.preset ?? ""} aria-label={`${agent.name} uses`} onChange={(event) => run(event.target.value ? setSetting(key, event.target.value) : store.rpc("config_delete", { domain: "settings", key }))}>
          <option value="">Same as Lead</option>
          {models.presets.map((preset) => (
            <option key={preset.slug} value={preset.slug}>{preset.slug}</option>
          ))}
        </select>
      }
    >
      <div className="model-card-body">
        <ModelName modelRef={config.ref} effort={config.reasoningEffort} facts />
        <p className="dim small">{agent.name} runs on a preset. Presets are shared with the team.</p>
      </div>
    </Card>
  );
}

export function ModelSection() {
  const settings = useConfig("settings");
  const models = useModelSettings();
  const { selected } = useTeam();
  const { error, run } = useRun();
  if (!settings || !models) return null;
  const match = matchPreset(models.active, models.presets);
  const subagentPreset = models.presets.find((preset) => preset.slug === models.subagent);
  return (
    <>
      <SectionHead title="Model" />
      <div className="stack">
        {selected.member ? <MemberModelCard agent={selected} models={models} run={run} /> : <Card
          title="Chat"
          data-model-job="chat"
          right={
            <button type="button" className="btn sm" data-action="browse-models" onClick={() => openBrowse({ kind: "active" })}>
              Browse models…
            </button>
          }
        >
          <div className="model-card-body">
            <ModelName modelRef={models.active.ref} effort={models.active.reasoningEffort} facts>
              {models.active.reasoningEffort !== "none" ? (
                <>
                  <span className="dim"> · </span>
                  <span className={match?.effortDiffers ? "differs" : undefined}>{models.active.reasoningEffort}</span>
                </>
              ) : null}
            </ModelName>
            <p className="dim small">Reasoning and presets are also on the model chip in the composer.</p>
          </div>
        </Card>}

        <Card
          title="Subagents"
          data-model-job="subagent"
          right={
            <select className="select" data-field="subagent-preset" value={models.subagent ?? ""} onChange={(event) => run(setSubagent(models, event.target.value || undefined))} aria-label="Subagents use">
              <option value="">Same as chat</option>
              {models.presets.map((preset) => (
                <option key={preset.slug} value={preset.slug}>{preset.slug}</option>
              ))}
            </select>
          }
        >
          <div className="model-card-body">
            {subagentPreset ? (
              <ModelName modelRef={subagentPreset.config.ref} effort={subagentPreset.config.reasoningEffort} facts />
            ) : (
              <span className="dim">Subagents, background agents, and cron jobs run on the chat model.</span>
            )}
          </div>
        </Card>

        <Card
          title="Presets"
          right={
            <button type="button" className="btn sm" data-action="add-preset" onClick={() => openBrowse({ kind: "new-preset" })}>
              <Icon name="plus" size={13} /> Add preset…
            </button>
          }
        >
          {models.presets.length === 0 ? (
            <p className="dim small model-card-body">A preset is a named model and reasoning effort. Add one to switch to it from the composer or run subagents on it.</p>
          ) : (
            <PresetList models={models} run={run} />
          )}
        </Card>

        <ExtensionModelFields settings={settings} run={run} />
        {error ? <div className="err">{error}</div> : null}
      </div>
    </>
  );
}
