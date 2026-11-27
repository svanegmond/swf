import { afterEach, describe, expect, it } from "vitest";
import type { Cursor, EntryId, EntryRecord, Page } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { context } from "../server/factory.ts";
import { summarizeEntries, summarizeEntry } from "../server/entries-summary.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
});

type SummaryPage = {
  items: {
    id: number;
    kind: string;
    role?: string;
    toolName?: string;
    isError?: boolean;
    preview: string;
    bytes: number;
    childConvId?: number;
    taskId?: number;
  }[];
  next?: unknown;
};

async function seedTools(factory: Awaited<ReturnType<typeof fauxApp>>["factory"], faux: Awaited<ReturnType<typeof fauxApp>>["faux"]) {
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("pages_create", { path: "alpha", content: "# Alpha\n" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("pages_read", { path: "missing-page" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("pages_create", { path: "beta", content: "# Beta\n" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("seeded"),
  ]);
  await (await factory.root.submit({ type: "input", content: "seed timeline" }, context)).wait(context);
}

describe("entries_summary", () => {
  it("filters by kind, toolName, errorsOnly, and search", async () => {
    const { app, factory, faux } = await fauxApp();
    open.push(app);
    await seedTools(factory, faux);

    const kinds = (await app.operations.callFromBrowser("entries_summary", {
      conv: "root",
      kinds: ["pi.tool-result"],
      order: "ascending",
      limit: 50,
    })) as SummaryPage;
    expect(kinds.items.length).toBeGreaterThanOrEqual(2);
    expect(kinds.items.every((row) => row.kind === "pi.tool-result")).toBe(true);

    const byTool = (await app.operations.callFromBrowser("entries_summary", {
      conv: "root",
      toolName: "pages_read",
      limit: 20,
    })) as SummaryPage;
    expect(byTool.items.length).toBeGreaterThanOrEqual(1);
    expect(byTool.items.every((row) => row.toolName === "pages_read")).toBe(true);

    const errors = (await app.operations.callFromBrowser("entries_summary", {
      conv: "root",
      errorsOnly: true,
      limit: 20,
    })) as SummaryPage;
    expect(errors.items.length).toBeGreaterThanOrEqual(1);
    expect(errors.items.every((row) => row.isError === true)).toBe(true);
    expect(errors.items.some((row) => /missing|not found|no such/i.test(row.preview))).toBe(true);

    const search = (await app.operations.callFromBrowser("entries_summary", {
      conv: "root",
      search: "alpha",
      limit: 20,
    })) as SummaryPage;
    expect(search.items.length).toBeGreaterThanOrEqual(1);
    expect(search.items.some((row) => /alpha/i.test(row.preview) || row.toolName === "pages_create")).toBe(true);
  });

  it("pages with limit and cursor", async () => {
    const { app, factory, faux } = await fauxApp();
    open.push(app);
    await seedTools(factory, faux);

    const first = (await app.operations.callFromBrowser("entries_summary", {
      conv: "root",
      order: "ascending",
      limit: 2,
    })) as SummaryPage;
    expect(first.items).toHaveLength(2);
    expect(first.next).toBeDefined();

    const second = (await app.operations.callFromBrowser("entries_summary", {
      conv: "root",
      order: "ascending",
      limit: 2,
      cursor: first.next,
    })) as SummaryPage;
    expect(second.items).toHaveLength(2);
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    expect(second.items.map((row) => row.id)).not.toEqual(first.items.map((row) => row.id));
  });

  it("links child conversations from tool details", async () => {
    const { app, factory, faux } = await fauxApp();
    open.push(app);
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("subagent_run", { task: "list pages/" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("spawned"),
    ]);
    await (await factory.root.submit({ type: "input", content: "spawn" }, context)).wait(context);

    const page = (await app.operations.callFromBrowser("entries_summary", {
      conv: "root",
      kinds: ["pi.tool-result"],
      toolName: "subagent_run",
      limit: 10,
    })) as SummaryPage;
    expect(page.items.length).toBeGreaterThanOrEqual(1);
    const child = page.items.find((row) => row.childConvId !== undefined);
    expect(child?.childConvId).toEqual(expect.any(Number));
    expect(child!.childConvId!).toBeGreaterThan(0);
  });

  it("keeps rows far smaller than the raw entry", () => {
    const huge = "x".repeat(50_000);
    const entry = {
      id: 42 as never,
      conversationId: 1 as never,
      kind: "pi.tool-result",
      model: [
        {
          role: "toolResult" as const,
          toolCallId: "c1",
          toolName: "bash",
          content: [{ type: "text" as const, text: huge }],
          isError: false,
          timestamp: 1,
        },
      ],
    };
    const row = summarizeEntry(entry);
    expect(row.bytes).toBeGreaterThan(50_000);
    expect(row.preview.length).toBeLessThanOrEqual(161);
    expect(Buffer.byteLength(JSON.stringify(row))).toBeLessThan(500);
  });

  it("search sees clipped bash args and toolName matches any call in a multi-tool turn", async () => {
    const entries: EntryRecord[] = [
      {
        id: 1 as never,
        conversationId: 1 as never,
        kind: "pi.assistant",
        model: [
          {
            role: "assistant",
            content: [
              { type: "toolCall", id: "a", name: "pages_read", arguments: { path: "notes" } },
              {
                type: "toolCall",
                id: "b",
                name: "bash",
                arguments: { command: "sqlite3 .swf/factory.sqlite 'select 1'" },
              },
            ],
            api: "openai-responses",
            provider: "faux",
            model: "faux-1",
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: "toolUse",
            timestamp: 1,
          },
        ],
      },
      {
        id: 2 as never,
        conversationId: 1 as never,
        kind: "pi.tool-result",
        model: [
          {
            role: "toolResult",
            toolCallId: "b",
            toolName: "bash",
            content: [{ type: "text", text: "ok" }],
            isError: false,
            timestamp: 2,
          },
        ],
      },
    ];

    const row = summarizeEntry(entries[0]!);
    expect(row.toolName).toBe("pages_read");
    expect(row.toolNames).toEqual(["pages_read", "bash"]);
    expect(row.preview).toMatch(/tool:bash\(sqlite3/);

    const found = await summarizeEntries(memoryLoad(entries), {
      toolName: "bash",
      search: "sqlite3",
      order: "ascending",
      limit: 10,
    });
    expect(found.items.map((item) => item.id)).toEqual([1]);
    expect(found.items[0]!.preview).toMatch(/sqlite3/);
  });

  it("emits a working next cursor when a filtered scan hits the scan bound", async () => {
    const maxScan = 20;
    const entries: EntryRecord[] = Array.from({ length: 40 }, (_, index) => {
      const id = index + 1;
      const hit = id === 35;
      return {
        id: id as never,
        conversationId: 1 as never,
        kind: "pi.assistant",
        model: [
          {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: `c${id}`,
                name: "bash",
                arguments: { command: hit ? "sqlite3 .swf/factory.sqlite '.tables'" : `echo skip-${id}` },
              },
            ],
            api: "openai-responses",
            provider: "faux",
            model: "faux-1",
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: "toolUse",
            timestamp: id,
          },
        ],
      };
    });

    const load = memoryLoad(entries);
    const first = await summarizeEntries(
      load,
      { toolName: "bash", search: "sqlite3", order: "ascending", limit: 5 },
      { maxScan },
    );
    expect(first.items).toEqual([]);
    expect(first.next).toEqual({ swfSummary: { order: "ascending", minEntryId: maxScan + 1 } });

    const second = await summarizeEntries(
      load,
      { toolName: "bash", search: "sqlite3", order: "ascending", limit: 5, cursor: first.next },
      { maxScan },
    );
    expect(second.items.map((item) => item.id)).toEqual([35]);
    expect(second.items[0]!.preview).toMatch(/sqlite3/);
  });
});

type BoundQuery = { minEntryId?: EntryId; maxEntryId?: EntryId; order: "ascending" | "descending" };

/** In-memory `entries` page source for unit tests of filtered scan / preview behavior. */
function memoryLoad(entries: EntryRecord[]) {
  const sorted = [...entries].sort((a, b) => (a.id as number) - (b.id as number));
  return async (query: BoundQuery, limit: number, _cursor: Cursor | undefined): Promise<Page<EntryRecord, Cursor>> => {
    let slice = sorted;
    if (query.minEntryId !== undefined) slice = slice.filter((entry) => (entry.id as number) >= (query.minEntryId as number));
    if (query.maxEntryId !== undefined) slice = slice.filter((entry) => (entry.id as number) <= (query.maxEntryId as number));
    if (query.order === "descending") slice = [...slice].reverse();
    const items = slice.slice(0, limit);
    const exhausted = items.length < limit || items.length === slice.length;
    if (exhausted) return { items };
    const last = items[items.length - 1]!.id as number;
    const nextQuery =
      query.order === "ascending"
        ? { ...query, minEntryId: (last + 1) as EntryId }
        : { ...query, maxEntryId: (last - 1) as EntryId };
    return { items, next: { swfSummary: nextQuery } as Cursor };
  };
}
