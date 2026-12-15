import { modelMaker } from "../../../shared/catalog-filter.ts";
import type { CatalogRow } from "../../../shared/catalog-types.ts";

/** 1M, 200k, 8,192. */
export function tokens(count: number | null): string {
  if (count === null) return "";
  if (count >= 1_000_000) return `${+(count / 1_000_000).toFixed(1)}M`;
  if (count >= 10_000) return `${Math.round(count / 1000)}k`;
  return count.toLocaleString();
}

/** $ per token as $ per million tokens: $3, $0.30, $22.50. */
export function perMillion(perToken: number): string {
  // Round off float noise first: 1e-7 * 1e6 is 0.09999999999999999, which would print as $0.1.
  const value = Math.round(perToken * 1e12) / 1e6;
  if (value === 0) return "$0";
  if (value >= 100) return `$${Math.round(value)}`;
  if (Number.isInteger(value)) return `$${value}`;
  return `$${value < 0.1 ? +value.toPrecision(2) : value.toFixed(2)}`;
}

/** "$3 / $15", or "Free". Empty when the price is unknown. */
export function priceShort(row: CatalogRow | undefined): string {
  const pricing = row?.pricing;
  if (!pricing) return "";
  if (pricing.prompt === 0 && pricing.completion === 0) return "Free";
  return `${perMillion(pricing.prompt)} / ${perMillion(pricing.completion)}`;
}

/** "1.1M context · $1 / $5 per M · agentic 43.2", leaving out what the catalog does not know. */
export function factsLine(row: CatalogRow | undefined): string {
  if (!row) return "";
  const price = priceShort(row);
  return [
    row.contextLength ? `${tokens(row.contextLength)} context` : "",
    price === "Free" ? "Free" : price ? `${price} per M` : "",
    row.agenticScore !== null ? `agentic ${row.agenticScore}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "Jan 2025" from an ISO date or unix seconds. */
export function monthYear(value: string | number | null): string {
  if (value === null) return "";
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { month: "short", year: "numeric" });
}

/** The display name without a "Vendor: " prefix, which the ref already carries. */
export function shortName(row: CatalogRow | undefined, ref: string): string {
  if (!row) return ref.slice(ref.lastIndexOf("/") + 1);
  return row.name.replace(/^[^:]{1,40}:\s+/, "");
}

/**
 * Every catalog model's display label, by ref: its short name, plus " (<provider>)" when the provider is not
 * the maker or the same name is served by more than one provider. The one label model names use everywhere.
 */
export function catalogLabels(rows: readonly CatalogRow[]): Map<string, string> {
  const providersByName = new Map<string, Set<string>>();
  for (const row of rows) {
    const name = shortName(row, row.ref);
    providersByName.set(name, (providersByName.get(name) ?? new Set()).add(row.provider));
  }
  return new Map(
    rows.map((row) => {
      const name = shortName(row, row.ref);
      const showProvider = row.provider !== modelMaker(row) || providersByName.get(name)!.size > 1;
      return [row.ref, showProvider ? `${name} (${row.provider})` : name];
    }),
  );
}
