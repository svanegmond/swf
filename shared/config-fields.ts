import type { Domain } from "./domains.ts";

/** JSON Schema annotation. A string, or a list of strings, marked with this is a model ref the Model page edits. */
export const MODEL_FIELD = "x-swf-model";

export type ConfigFieldKind = "boolean" | "integer" | "number" | "string" | "enum" | "list" | "map" | "json";
export type ConfigField = {
  key: string;
  kind: ConfigFieldKind;
  description: string;
  optional: boolean;
  values?: readonly (string | number | boolean | null)[];
  item?: ConfigFieldKind;
  /** This string, or this list of strings, is a catalog model ref. The Model page is its editor. */
  model?: true;
};
export type DomainDescription = { domain: Domain; file: string; note: string; fields: ConfigField[] };
