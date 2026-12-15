import { useState } from "react";
import type { CatalogRow } from "../../../shared/catalog-types.ts";
import type { ModelSettings } from "../../../shared/model-config.ts";
import { freePresetSlug, presetSlugError, toPresetSlug } from "../../../shared/preset-slug.ts";
import { Floating } from "./floating.tsx";
import { createPreset } from "./model-settings.ts";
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

/** Make preset…: name a new preset on this model. Enter creates; Esc or a click outside closes without saving. */
export function NewPresetPopover({ anchor, row, modelRef, models, onCreated, onClose }: { anchor: HTMLElement; row: CatalogRow | undefined; modelRef: string; models: ModelSettings; onCreated: () => void; onClose: () => void }) {
  const [error, setError] = useState("");
  const slugs = models.presets.map((preset) => preset.slug);
  return (
    <Floating anchor={anchor} placement="below-end" onClose={onClose} className="save-preset" label="New preset">
      <PresetNameField
        initial={freePresetSlug(shortName(row, modelRef), slugs)}
        taken={slugs}
        action="Create"
        onSubmit={(slug) => void createPreset(models, slug, row, modelRef).then(onCreated, (e: Error) => setError(e.message))}
      />
      {error ? <div className="small err-text">{error}</div> : null}
    </Floating>
  );
}
