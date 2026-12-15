import type { ConfigField } from "../../../shared/config-fields.ts";

/**
 * Config key prefixes that a curated Settings card already edits.
 * `setSetting` and `setUi` accept only keys under these prefixes (compile-time enforced),
 * and All settings hides them so every key has exactly one editor.
 */
const COVERED_BY_CARDS = {
  settings: ["models", "compaction", "afterFailedRun", "extensions", "snippets", "pinnedSkills", "team.operator", "team.lead", "team.members", "team.paused", "team.andon", "team.circuitBreaker", "followMain"],
  ui: ["theme", "typeface", "title", "nav", "panels", "bars", "hotkeys", "showCronRuns"],
} as const;

type UnderPrefix<P extends string> = P | `${P}.${string}`;
export type CoveredSettingKey = UnderPrefix<(typeof COVERED_BY_CARDS.settings)[number]>;
export type CoveredUiKey = UnderPrefix<(typeof COVERED_BY_CARDS.ui)[number]>;

export type AllSettingsDomain = "settings" | "ui";

function isUnder(key: string, prefix: string): boolean {
  return key === prefix || key.startsWith(`${prefix}.`);
}

/** The fields at or under one key prefix, in schema order: what a card for that prefix edits. */
export function fieldsUnder(fields: readonly ConfigField[], prefix: string): ConfigField[] {
  return fields.filter((field) => isUnder(field.key, prefix));
}

export function filterAllSettingsFields(domain: AllSettingsDomain, fields: ConfigField[]): ConfigField[] {
  return fields.filter((field) => {
    // The bag itself is a map; plugin fields under extensionSettings.<name>.* are the rows that matter.
    if (domain === "settings" && field.key === "extensionSettings") return false;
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

type ConfigEditorKind = "switch" | "select" | "enum-list" | "text" | "json";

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
