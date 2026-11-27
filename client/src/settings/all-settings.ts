import type { ConfigField } from "../../../shared/config-fields.ts";
import { COVERED_BY_CARDS } from "./covered-keys.ts";

export type AllSettingsDomain = "settings" | "ui";

export function isUnder(key: string, prefix: string): boolean {
  return key === prefix || key.startsWith(`${prefix}.`);
}

export function filterAllSettingsFields(domain: AllSettingsDomain, fields: ConfigField[]): ConfigField[] {
  return fields.filter((field) => {
    // The bag itself is a map; plugin fields under extensionSettings.<name>.* are the rows that matter.
    if (domain === "settings" && field.key === "extensionSettings") return false;
    if (field.model) return false;
    return !COVERED_BY_CARDS[domain].some((prefix) => isUnder(field.key, prefix));
  });
}

export function valueAtPath(root: unknown, key: string): unknown {
  if (key === "") return root;
  let node: unknown = root;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

export function fieldValueIsSet(field: ConfigField, value: unknown): boolean {
  return !field.optional || value !== undefined;
}

export type ConfigEditorKind = "switch" | "select" | "enum-list" | "text" | "json";

export function editorKindForField(field: ConfigField): ConfigEditorKind {
  if (field.kind === "boolean") return "switch";
  if (field.kind === "enum") return "select";
  if (field.kind === "list" && field.item === "enum" && field.values?.length) return "enum-list";
  if (field.kind === "string" || field.kind === "integer" || field.kind === "number") return "text";
  return "json";
}

export function formatConfigEditorValue(field: ConfigField, value: unknown): string {
  if (!fieldValueIsSet(field, value)) return "";
  if (editorKindForField(field) === "json") return JSON.stringify(value ?? null, null, 2);
  if (field.kind === "integer" || field.kind === "number") return String(value);
  return String(value ?? "");
}

export function parseConfigEditorValue(field: ConfigField, raw: string): unknown {
  if (editorKindForField(field) === "json") return JSON.parse(raw);
  if (field.kind === "integer") return Number.parseInt(raw, 10);
  if (field.kind === "number") return Number.parseFloat(raw);
  return raw;
}
