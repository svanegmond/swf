// Records OpenRouter's real GET /models body for test/provider-contract.test.ts.
// Run by hand when the catalog's shape or modalities drift: node scripts/record-openrouter-models.mjs
// Keeps only chat models and only the fields server/openrouter-capability.ts reads; one model per line so a refresh diffs cleanly.
const KEEP = ["id", "name", "created", "knowledge_cutoff", "expiration_date", "context_length", "hugging_face_id", "alias_target", "architecture", "pricing", "top_provider", "supported_parameters", "default_parameters", "reasoning"];
import { writeFileSync } from "node:fs";
import { isChatModel } from "../shared/catalog-filter.ts";
import { wireEntryToCatalogRow } from "../server/openrouter-capability.ts";

const response = await fetch("https://openrouter.ai/api/v1/models?output_modalities=all");
if (!response.ok) throw new Error(`OpenRouter /models answered ${response.status}`);
const { data } = await response.json();

const chat = data
  .filter((entry) => isChatModel(wireEntryToCatalogRow(entry)))
  .map((entry) => {
    const kept = Object.fromEntries(KEEP.filter((key) => entry[key] !== undefined).map((key) => [key, entry[key]]));
    const agentic = entry.benchmarks?.artificial_analysis?.agentic_index;
    return agentic === undefined ? kept : { ...kept, benchmarks: { artificial_analysis: { agentic_index: agentic } } };
  })
  .sort((a, b) => a.id.localeCompare(b.id));

const file = new URL("../test/fixtures/openrouter-models.json", import.meta.url);
writeFileSync(file, `{"data":[\n${chat.map((entry) => JSON.stringify(entry)).join(",\n")}\n]}\n`);
console.log(`recorded ${chat.length} chat models of ${data.length}`);
