import { useRef, useState } from "react";
import { allowedEfforts } from "../../../shared/catalog-filter.ts";
import { appliedPreset, chatModel } from "../../../shared/model-config.ts";
import { uiState } from "../uistate.ts";
import { Icon } from "../ui.tsx";
import { openBrowse } from "./browse-state.ts";
import { useCatalog } from "./catalog.ts";
import { EffortOptions } from "./EffortOptions.tsx";
import { Floating, MenuList, usePointerTip } from "./floating.tsx";
import { shortName, tokens } from "./format.ts";
import { ModelTip } from "./ModelFacts.tsx";
import { applyActiveConfig, applyPresetToActive, restoreChatModel, useModelSettings } from "./model-settings.ts";

/**
 * The active model config in the composer: hover for the model's facts, click for reasoning, the presets in Settings
 * order, and Browse models…. It names the matching preset when there is one; an effort that differs from that preset shows in the accent.
 */
export function ComposerModelChip() {
  const models = useModelSettings();
  const catalog = useCatalog();
  const chip = useRef<HTMLButtonElement>(null);
  const reasoningItem = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [flyout, setFlyout] = useState(false);
  const [error, setError] = useState("");
  const active = models?.active;
  const row = active ? catalog.byRef.get(active.ref) : undefined;
  const { handlers, tip } = usePointerTip(() => (active ? <ModelTip modelRef={active.ref} row={row} effort={active.reasoningEffort} /> : null), !open);
  if (!models || !active) return null;

  const match = appliedPreset(models);
  const efforts = allowedEfforts(row);
  const missing = catalog.rows !== null && !row;
  const close = () => {
    setFlyout(false);
    setOpen(false);
  };
  const chat = chatModel(models);
  const onChat = models.activePreset === undefined;
  const applyPreset = (preset: (typeof models.presets)[number]) => {
    close();
    applyPresetToActive(models, preset).catch((e: Error) => setError(e.message));
  };
  const applyEffort = (next: typeof active) => {
    close();
    applyActiveConfig(models, next).catch((e: Error) => setError(e.message));
  };
  const effortShown = active.reasoningEffort !== "none" && (!match || match.effortDiffers);
  const go = (action: () => void) => () => {
    close();
    action();
  };

  return (
    <>
      <button
        ref={chip}
        type="button"
        className={missing ? "model-chip missing" : "model-chip"}
        data-action="model-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setError("");
          setFlyout(false);
          setOpen(!open);
        }}
        {...handlers}
      >
        <span className={match ? "mono" : undefined}>{match ? match.preset.slug : shortName(row, active.ref)}</span>
        {effortShown ? (
          <>
            <span className="dim">·</span>
            <span className={match?.effortDiffers ? "differs" : undefined}>{active.reasoningEffort}</span>
          </>
        ) : null}
        {missing ? <span className="dim">· not in catalog</span> : null}
        <Icon name="down" size={12} />
      </button>
      {tip}
      {error ? <span className="small err-text">{error}</span> : null}
      {open && chip.current ? (
        <Floating anchor={chip.current} placement="above" onClose={close} className="chip-menu" label="Model">
          <MenuList label="Model">
            <div className="menu-row">
              <span className="grow">Context</span>
              <span className="dim">{tokens(row?.contextLength ?? null) || "unknown"}</span>
            </div>
            {efforts.length > 0 ? (
              <button
                ref={reasoningItem}
                type="button"
                role="menuitem"
                className="menu-item"
                data-action="reasoning"
                aria-haspopup="menu"
                aria-expanded={flyout}
                onClick={() => setFlyout(!flyout)}
                onKeyDown={(event) => event.key === "ArrowRight" && setFlyout(true)}
              >
                <span className="grow">Reasoning</span>
                <span className={match?.effortDiffers ? "differs" : "dim"}>{active.reasoningEffort}</span>
                <Icon name="chevron" size={12} />
              </button>
            ) : null}
            <div className="menu-sep" />
            <button
              type="button"
              role="menuitemradio"
              aria-checked={onChat}
              className="menu-item"
              data-action="chat-model"
              onClick={() => {
                close();
                restoreChatModel(models).catch((e: Error) => setError(e.message));
              }}
            >
              <span className="menu-mark">{onChat ? <Icon name="check" size={12} /> : ""}</span>
              <span className="grow">Chat model</span>
              <span className="dim small">
                {shortName(catalog.byRef.get(chat.ref), chat.ref)}
                {chat.reasoningEffort !== "none" ? ` · ${chat.reasoningEffort}` : ""}
              </span>
            </button>
            {models.presets.length === 0 ? (
              <button type="button" role="menuitem" className="menu-item dim" data-action="no-presets" onClick={go(() => openBrowse({ kind: "new-preset" }))}>
                <span className="menu-mark" aria-hidden="true" />
                <span className="grow">No presets yet</span>
              </button>
            ) : null}
            {models.presets.map((preset) => {
              const isMatch = models.activePreset === preset.slug;
              return (
                <button
                  key={preset.slug}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isMatch && !match?.effortDiffers}
                  className="menu-item"
                  data-preset={preset.slug}
                  onClick={() => applyPreset(preset)}
                >
                  <span className="menu-mark">{isMatch && !(match?.effortDiffers ?? false) ? <Icon name="check" size={12} /> : ""}</span>
                  <span className={isMatch && (match?.effortDiffers ?? false) ? "mono grow differs" : "mono grow"} title={preset.slug}>{preset.slug}</span>
                  <span className="dim small">
                    {shortName(catalog.byRef.get(preset.config.ref), preset.config.ref)}
                    {preset.config.reasoningEffort !== "none" ? ` · ${preset.config.reasoningEffort}` : ""}
                  </span>
                </button>
              );
            })}
            <div className="menu-sep" />
            <button type="button" role="menuitem" className="menu-item" data-action="browse-models" onClick={go(() => openBrowse({ kind: "active" }))}>
              <span className="grow">Browse models…</span>
            </button>
            <button type="button" role="menuitem" className="menu-item" data-action="manage-presets" onClick={go(() => uiState.openSettings("model"))}>
              <span className="grow">Manage presets…</span>
            </button>
          </MenuList>
        </Floating>
      ) : null}
      {open && flyout && reasoningItem.current ? (
        <Floating anchor={reasoningItem.current} placement="right" onClose={() => setFlyout(false)} className="flyout" label="Reasoning effort">
          <EffortOptions
            efforts={efforts}
            current={active.reasoningEffort}
            presetEffort={match?.preset.config.reasoningEffort}
            onPick={(reasoningEffort) => applyEffort({ ...active, reasoningEffort })}
            onBack={() => {
              setFlyout(false);
              reasoningItem.current?.focus();
            }}
          />
        </Floating>
      ) : null}
    </>
  );
}
