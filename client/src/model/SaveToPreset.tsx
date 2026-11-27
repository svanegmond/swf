import { useState } from "react";
import type { CatalogRow } from "../../../shared/catalog-types.ts";
import type { ModelSettings } from "../../../shared/model-config.ts";
import { freePresetSlug, presetSlugError, toPresetSlug } from "../../../shared/preset-slug.ts";
import { Floating, MenuList } from "./floating.tsx";
import { createPreset, savePresetModel } from "./model-settings.ts";
import { shortName } from "./format.ts";

/** A preset name field. What you type is shown as the slug it saves as; Enter creates. */
export function PresetNameField({ initial, taken, allow, action, onSubmit }: { initial: string; taken: readonly string[]; allow?: string; action: string; onSubmit: (slug: string) => void }) {
  const [text, setText] = useState(initial);
  const slug = toPresetSlug(text);
  const error = presetSlugError(slug, taken, allow);
  return (
    <form
      className="preset-name"
      onSubmit={(event) => {
        event.preventDefault();
        if (!error) onSubmit(slug);
      }}
    >
      <input className="input mono" data-field="preset-name" autoFocus value={text} onChange={(event) => setText(event.target.value)} onFocus={(event) => event.target.select()} aria-label="Preset name" />
      <div className={error && text ? "small err-text" : "small dim"}>{error && text ? error : `Saved as ${slug || "…"}`}</div>
      <div className="row end">
        <button className="btn sm primary" type="submit" disabled={Boolean(error)} data-action="preset-name-submit">{action}</button>
      </div>
    </form>
  );
}

/**
 * Save to preset…: point an existing preset at this model, or name a new one. Applies on click; Esc or a click
 * outside closes without saving. `onSaved` gets the confirmation text for the row.
 */
export function SaveToPreset({ anchor, row, modelRef, models, startNew, onSaved, onClose }: { anchor: HTMLElement; row: CatalogRow | undefined; modelRef: string; models: ModelSettings; startNew?: boolean; onSaved: (message: string) => void; onClose: () => void }) {
  const [naming, setNaming] = useState(startNew === true);
  const [error, setError] = useState("");
  const slugs = models.presets.map((preset) => preset.slug);
  const done = (message: string) => {
    onSaved(message);
    onClose();
  };
  const fail = (e: unknown) => setError((e as Error).message);
  return (
    <Floating anchor={anchor} placement="below-end" onClose={onClose} className="save-preset" label="Save to preset">
      {naming ? (
        <PresetNameField
          initial={freePresetSlug(shortName(row, modelRef), slugs)}
          taken={slugs}
          action="Create"
          onSubmit={(slug) => void createPreset(models, slug, row, modelRef).then(() => done(`Created ${slug}`), fail)}
        />
      ) : (
        <MenuList label="Presets">
          {models.presets.map((preset) => (
            <button
              key={preset.slug}
              type="button"
              role="menuitem"
              className="menu-item"
              data-preset={preset.slug}
              onClick={() =>
                void savePresetModel(models, preset.slug, row, modelRef).then(
                  ({ effortReset }) => done(effortReset ? `Saved to ${preset.slug} · reasoning reset to ${effortReset}` : `Saved to ${preset.slug}`),
                  fail,
                )
              }
            >
              <span className="mono grow" title={preset.slug}>{preset.slug}</span>
              <span className="dim small">{shortName(undefined, preset.config.ref)}</span>
            </button>
          ))}
          {models.presets.length > 0 ? <div className="menu-sep" /> : null}
          <button type="button" role="menuitem" className="menu-item" data-action="new-preset" onClick={() => setNaming(true)}>
            New preset…
          </button>
        </MenuList>
      )}
      {error ? <div className="small err-text">{error}</div> : null}
    </Floating>
  );
}
