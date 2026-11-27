import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";

const FIXTURE_DIR = join(import.meta.dirname, "fixtures/operations");
const CALLERS = ["agent", "browser"] as const;

type Caller = (typeof CALLERS)[number];

type FixtureCase = {
  name: string;
  callers: Caller[];
  request: Record<string, unknown>;
  expectKeys?: string[];
  expectAbsent?: string[];
  expectValues?: Record<string, unknown>;
  maxBytes?: number;
  note: string;
};

type OperationFixture = {
  operation: string;
  bootstrap?: { files?: Record<string, string> };
  cases: FixtureCase[];
};

function pointerGet(value: unknown, pointer: string): unknown {
  if (!pointer.startsWith("/")) throw new Error(`pointer must start with /: ${pointer}`);
  const parts = pointer.slice(1).split("/").filter((part) => part.length > 0);
  let cur: unknown = value;
  for (const part of parts) {
    if (cur === null || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      const index = Number(part);
      if (!Number.isInteger(index)) return undefined;
      cur = cur[index];
    } else {
      cur = (cur as Record<string, unknown>)[part];
    }
  }
  return cur;
}

function loadFixtures(): { file: string; fixture: OperationFixture }[] {
  const files = readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
  const loaded: { file: string; fixture: OperationFixture }[] = [];
  const names = new Set<string>();
  for (const file of files) {
    const fixture = JSON.parse(readFileSync(join(FIXTURE_DIR, file), "utf8")) as OperationFixture;
    const stem = file.replace(/\.json$/, "");
    if (fixture.operation !== stem) throw new Error(`${file}: operation must match filename (${fixture.operation} vs ${stem})`);
    if (names.has(fixture.operation)) throw new Error(`duplicate operation fixture: ${fixture.operation}`);
    names.add(fixture.operation);
    if (!Array.isArray(fixture.cases) || fixture.cases.length === 0) throw new Error(`${file}: cases must be a non-empty array`);
    for (const row of fixture.cases) {
      if (!row.name || !row.note) throw new Error(`${file}: each case needs name and note`);
      if (!row.callers?.length) throw new Error(`${file} ${row.name}: callers required`);
      for (const caller of row.callers) {
        if (!CALLERS.includes(caller)) throw new Error(`${file} ${row.name}: unknown caller ${caller}`);
      }
    }
    loaded.push({ file, fixture });
  }
  return loaded;
}

function findTool(app: Awaited<ReturnType<typeof fauxApp>>["app"], name: string) {
  const tool = app.factory.registry
    .snapshot()
    .installed()
    .flatMap((extension) => extension.tools ?? [])
    .find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
}

function assertCase(result: unknown, row: FixtureCase, label: string): void {
  for (const path of row.expectKeys ?? []) {
    expect(pointerGet(result, path), `${label} missing ${path}`).not.toBeUndefined();
  }
  for (const path of row.expectAbsent ?? []) {
    expect(pointerGet(result, path), `${label} should not have ${path}`).toBeUndefined();
  }
  for (const [path, want] of Object.entries(row.expectValues ?? {})) {
    expect(pointerGet(result, path), `${label} at ${path}`).toEqual(want);
  }
  if (row.maxBytes !== undefined) {
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(row.maxBytes);
  }
}

const fixtures = loadFixtures();

describe("operation fixture cookbook", () => {
  for (const { file, fixture } of fixtures) {
    for (const row of fixture.cases) {
      for (const caller of row.callers) {
        it(`${fixture.operation} (${file}) — ${row.name} [${caller}]`, async () => {
          const { app } = await fauxApp({}, { files: fixture.bootstrap?.files });
          try {
            let result: unknown;
            if (caller === "browser") {
              result = await app.operations.callFromBrowser(fixture.operation, row.request);
            } else {
              const tool = findTool(app, fixture.operation);
              const out = await tool.execute(row.request, {} as never, context);
              if (out.isError) throw new Error(out.output?.map((item) => (item.type === "text" ? item.text : "")).join("\n") ?? "tool error");
              result = out.structuredOutput ?? JSON.parse((out.output ?? []).find((item) => item.type === "text")?.text ?? "null");
            }
            assertCase(result, row, `${fixture.operation}/${row.name}/${caller}`);
          } finally {
            await app.close();
          }
        });
      }
    }
  }
});