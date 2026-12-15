import { type ConfigField, type ConfigFieldKind, type DomainDescription } from "../shared/config-fields.ts";
import { DOMAIN_FILES, type Domain } from "../shared/domains.ts";
import { CronSchema, SettingsSchema, UiSchema } from "./config-schema.ts";

type JsonSchema = Record<string, unknown>;

const DOMAIN_SCHEMAS: Record<Domain, JsonSchema> = {
  settings: SettingsSchema as JsonSchema,
  cron: CronSchema as JsonSchema,
  ui: UiSchema as JsonSchema,
};

function leafKind(schema: JsonSchema): ConfigFieldKind {
  if (Array.isArray(schema.enum)) return "enum";
  switch (schema.type) {
    case "boolean":
      return "boolean";
    case "integer":
      return "integer";
    case "number":
      return "number";
    case "string":
      return "string";
    default:
      return "json";
  }
}

function fieldDescription(schema: JsonSchema, key: string): string {
  const text = schema.description;
  if (typeof text !== "string" || text.trim() === "") throw new Error(`config field ${key} has no description`);
  return text;
}

function pushLeaf(schema: JsonSchema, key: string, optional: boolean, fields: ConfigField[]): void {
  fields.push({
    key,
    kind: leafKind(schema),
    description: fieldDescription(schema, key),
    optional,
    ...(Array.isArray(schema.enum) ? { values: schema.enum as ConfigField["values"] } : {}),
  });
}

function describeProperty(schema: JsonSchema, key: string, optional: boolean, fields: ConfigField[]): void {
  if (schema.type === "object" && schema.properties && schema.additionalProperties === false) {
    const required = (schema.required as string[] | undefined) ?? [];
    for (const [name, prop] of Object.entries(schema.properties as Record<string, JsonSchema>)) {
      describeProperty(prop, `${key}.${name}`, !required.includes(name), fields);
    }
    return;
  }
  if (schema.type === "object" && typeof schema.additionalProperties === "object" && schema.additionalProperties !== null) {
    const value = schema.additionalProperties as JsonSchema;
    if (value.type === "object" && value.properties) {
      const required = (value.required as string[] | undefined) ?? [];
      for (const [name, prop] of Object.entries(value.properties as Record<string, JsonSchema>)) {
        describeProperty(prop, `${key}.<name>.${name}`, !required.includes(name), fields);
      }
      return;
    }
    fields.push({
      key,
      kind: "map",
      description: fieldDescription(schema, key),
      optional,
      item: leafKind(value),
    });
    return;
  }
  if (schema.type === "array") {
    const items = schema.items as JsonSchema | undefined;
    if (items?.type === "object" && items.properties) {
      const required = (items.required as string[] | undefined) ?? [];
      const parts = Object.entries(items.properties as Record<string, JsonSchema>).map(
        ([name, prop]) => `${name}${required.includes(name) ? "" : " (optional)"}: ${typeof prop.description === "string" ? prop.description : leafKind(prop)}`,
      );
      fields.push({ key, kind: "json", description: `${fieldDescription(schema, key)} Each item has ${parts.join(" ")}`, optional });
      return;
    }
    const itemKind = items ? leafKind(items) : "json";
    fields.push({
      key,
      kind: "list",
      description: fieldDescription(schema, key),
      optional,
      item: itemKind,
      ...(Array.isArray(items?.enum) ? { values: items.enum as ConfigField["values"] } : {}),
    });
    return;
  }
  pushLeaf(schema, key, optional, fields);
}

/** One row per config field: objects with fixed properties flatten into dotted keys, a map of objects into `<name>` keys. */
export function describeSchema(schema: JsonSchema, prefix = ""): ConfigField[] {
  const fields: ConfigField[] = [];
  if (schema.type !== "object" || !schema.properties) return fields;
  const required = (schema.required as string[] | undefined) ?? [];
  for (const [name, prop] of Object.entries(schema.properties as Record<string, JsonSchema>)) {
    const key = prefix ? `${prefix}.${name}` : name;
    describeProperty(prop, key, !required.includes(name), fields);
  }
  return fields;
}

export function configDescribe(
  domain: Domain,
  keyPrefix?: string,
  extensionSettings?: ReadonlyMap<string, JsonSchema>,
): DomainDescription {
  const schema = DOMAIN_SCHEMAS[domain];
  const note = typeof schema.description === "string" ? schema.description : "";
  let fields = describeSchema(schema);
  if (domain === "settings" && extensionSettings) {
    for (const [name, pluginSchema] of extensionSettings) {
      fields.push(...describeSchema(pluginSchema, `extensionSettings.${name}`));
    }
  }
  if (keyPrefix !== undefined && keyPrefix !== "") {
    fields = fields.filter((field) => field.key === keyPrefix || field.key.startsWith(`${keyPrefix}.`));
  }
  return { domain, file: DOMAIN_FILES[domain], note, fields };
}
