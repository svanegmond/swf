import { useEffect, useState, type ReactNode } from "react";
import type { ConfigField, DomainDescription } from "../../../shared/config-fields.ts";
import { store, useConfig } from "../store.ts";
import { Card, Icon, SectionHead, Switch } from "../ui.tsx";
import { Err, useRpcError } from "./settings-helpers.tsx";
import {
  type AllSettingsDomain,
  editorKindForField,
  fieldValueIsSet,
  filterAllSettingsFields,
  formatConfigEditorValue,
  parseConfigEditorValue,
  valueAtPath,
} from "./all-settings.ts";

type RunRpc = (promise: Promise<unknown>) => Promise<void>;

export function ConfigFieldRow({
  domain,
  field,
  root,
  run,
}: {
  domain: AllSettingsDomain;
  field: ConfigField;
  root: unknown;
  run: RunRpc;
}) {
  const value = valueAtPath(root, field.key);
  const set = (next: unknown) => run(store.rpc("config_set", { domain, key: field.key, value: next }));
  const reset = () => run(store.rpc("config_delete", { domain, key: field.key }));
  const editorKind = editorKindForField(field);
  const showReset = field.optional && fieldValueIsSet(field, value);

  let control: ReactNode;
  if (editorKind === "switch") {
    control = <Switch checked={value === true} data-config-field={field.key} onChange={(next) => void set(next)} />;
  } else if (editorKind === "select") {
    control = (
      <select
        className="select grow"
        data-config-field={field.key}
        value={value === undefined || value === null ? "" : String(value)}
        onChange={(event) => {
          const next = event.target.value;
          if (next === "" && field.optional) void reset();
          else void set(next);
        }}
      >
        {field.optional || value === undefined ? <option value="">—</option> : null}
        {field.values?.map((option) => (
          <option key={String(option)} value={String(option ?? "")}>
            {String(option)}
          </option>
        ))}
      </select>
    );
  } else if (editorKind === "enum-list") {
    const current = Array.isArray(value) ? (value as unknown[]) : [];
    const choices = field.values ?? [];
    control = (
      <div className="row wrap" data-config-field={field.key}>
        {choices.map((option) => {
          const id = String(option);
          const checked = current.some((item) => item === option);
          return (
            <label key={id} className="row small">
              <input
                type="checkbox"
                checked={checked}
                onChange={() => {
                  const next = checked ? current.filter((item) => item !== option) : [...current, option];
                  void set(next);
                }}
              />
              {id}
            </label>
          );
        })}
      </div>
    );
  } else if (editorKind === "text") {
    const inputType = field.kind === "integer" || field.kind === "number" ? "number" : "text";
    control = (
      <input
        key={`${field.key}-${valueAtPath(root, field.key)}`}
        className="input mono grow"
        type={inputType}
        placeholder={field.optional ? "default" : undefined}
        data-config-field={field.key}
        defaultValue={formatConfigEditorValue(field, value)}
        onBlur={(event) => {
          const raw = event.target.value;
          if (raw === "" && field.optional && !fieldValueIsSet(field, value)) return;
          const parsed = parseConfigEditorValue(field, raw);
          if (parsed !== value && !(Number.isNaN(parsed) && typeof parsed === "number")) void set(parsed);
        }}
      />
    );
  } else {
    control = (
      <textarea
        key={`${field.key}-${JSON.stringify(value)}`}
        className="textarea mono"
        rows={4}
        data-config-field={field.key}
        defaultValue={formatConfigEditorValue(field, value)}
        onBlur={(event) => {
          const raw = event.target.value.trim();
          if (raw === "" && field.optional && !fieldValueIsSet(field, value)) return;
          try {
            const parsed = parseConfigEditorValue(field, raw);
            if (JSON.stringify(parsed) !== JSON.stringify(value)) void set(parsed);
          } catch {
            // invalid JSON stays in the box until the user fixes it
          }
        }}
      />
    );
  }

  return (
    <div className="all-settings-row" data-config-key={field.key}>
      <div className="mono small">{field.key}</div>
      <div className="dim small">{field.description}</div>
      <div className="row wrap" style={{ alignItems: "flex-start", gap: 8 }}>
        <span className="grow">{control}</span>
        {showReset ? (
          <button className="btn sm ghost" type="button" data-config-reset={field.key} onClick={() => void reset()}>
            <Icon name="refresh" size={12} /> Reset
          </button>
        ) : null}
      </div>
    </div>
  );
}

function DomainBlock({
  description,
  root,
  run,
}: {
  description: DomainDescription;
  root: unknown;
  run: RunRpc;
}) {
  if (description.fields.length === 0) return null;
  return (
    <div className="stack" data-config-domain={description.domain}>
      <div className="mono small dim">{description.file}</div>
      {description.fields.map((field) => (
        <ConfigFieldRow key={field.key} domain={description.domain as AllSettingsDomain} field={field} root={root} run={run} />
      ))}
    </div>
  );
}

/** What `config_describe` says about the settings and ui domains: the fields a card or All keys edits, with the schema's own descriptions. */
export function useConfigDescriptions(): DomainDescription[] {
  const [described, setDescribed] = useState<DomainDescription[]>([]);
  useEffect(() => {
    const domains: AllSettingsDomain[] = ["settings", "ui"];
    void Promise.all(domains.map((domain) => store.rpc<DomainDescription>("config_describe", { domain }))).then(setDescribed);
  }, []);
  return described;
}

/** Every settings and ui key no curated page edits, one row each: the same config_set an agent makes. */
export function AllKeysSection() {
  const docs = { settings: useConfig("settings"), ui: useConfig("ui") };
  const { error, run } = useRpcError();
  const described = useConfigDescriptions().map((desc) => ({ ...desc, fields: filterAllSettingsFields(desc.domain as AllSettingsDomain, desc.fields) }));
  return (
    <>
      <SectionHead title="All keys">Keys no other page edits.</SectionHead>
      <div className="stack" data-all-keys style={{ gap: 16 }}>
        {described.map((desc) => {
          const root = docs[desc.domain as AllSettingsDomain];
          return root ? <Card key={desc.domain}><DomainBlock description={desc} root={root} run={run} /></Card> : null;
        })}
        <Err text={error} />
      </div>
    </>
  );
}
