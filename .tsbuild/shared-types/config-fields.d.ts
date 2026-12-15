import type { Domain } from "./domains.ts";
export type ConfigFieldKind = "boolean" | "integer" | "number" | "string" | "enum" | "list" | "map" | "json";
export type ConfigField = {
    key: string;
    kind: ConfigFieldKind;
    description: string;
    optional: boolean;
    values?: readonly (string | number | boolean | null)[];
    item?: ConfigFieldKind;
};
export type DomainDescription = {
    domain: Domain;
    file: string;
    note: string;
    fields: ConfigField[];
};
