import { useEffect, useState, type ReactNode } from "react";
import type { ConfigField, DomainDescription } from "../../../shared/config-fields.ts";
import { listViews } from "../focus/view-registry.ts";
import { store, useConfig } from "../store.ts";
import { Card, Icon, Switch } from "../ui.tsx";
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

function ViewsField({ value, set }: { value: unknown; set: (next: unknown) => Promise<void> }) {
  const registered = listViews();
  const current = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const known = new Set(registered.map((view) => view.id));
  const extra = current.filter((id) => !known.has(id));
  const toggle = (id: string) => {
    const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    void set(next);
  };
  return (
    <div className="row wrap" data-config-field="cast">
      {registered.map((view) => (
        <label key={view.id} className="row small">
          <input type="checkbox" checked={current.includes(view.id)} onChange={() => toggle(view.id)} />
          {view.castLabel}
        </label>
      ))}
      {extra.map((id) => (
        <label key={id} className="row small">
          <input type="checkbox" checked onChange={() => toggle(id)} />
          {id}
        </label>
      ))}
    </div>
  );
}

function ConfigFieldRow({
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
  if (field.key === "cast") {
    control = <ViewsField value={value} set={set} />;
  } else if (editorKind === "switch") {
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
      <div className="mono small">{field.key === "cast" ? "Views" : field.key}</div>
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

export function AllSettingsDetails({ run }: { run: RunRpc }) {
  const docs = { settings: useConfig<unknown>("settings"), ui: useConfig<unknown>("ui") };
  const [described, setDescribed] = useState<DomainDescription[]>([]);
  useEffect(() => {
    const domains: AllSettingsDomain[] = ["settings", "ui"];
    void Promise.all(domains.map((domain) => store.rpc<DomainDescription>("config_describe", { domain }))).then((all) =>
      setDescribed(all.map((desc) => ({ ...desc, fields: filterAllSettingsFields(desc.domain as AllSettingsDomain, desc.fields) }))),
    );
  }, []);
  if (described.length === 0) return null;
  return (
    <details className="all-settings">
      <summary>All settings</summary>
      <Card>
        <div className="stack" style={{ marginTop: 8, gap: 16 }}>
          {described.map((desc) => {
            const root = docs[desc.domain as AllSettingsDomain];
            return root ? <DomainBlock key={desc.domain} description={desc} root={root} run={run} /> : null;
          })}
        </div>
      </Card>
    </details>
  );
}
