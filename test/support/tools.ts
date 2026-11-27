import type { App } from "../../server/app.ts";
import { context } from "../../server/factory.ts";

export async function callTool(app: App, name: string, args: Record<string, unknown>): Promise<{ text: string; value: unknown; isError: boolean }> {
  const tool = app.factory.registry
    .snapshot()
    .installed()
    .flatMap((extension) => extension.tools ?? [])
    .find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  const result = await tool.execute(args, {} as never, context);
  const text = (result.output ?? []).map((item) => (item.type === "text" ? item.text : `<${item.type}>`)).join("\n");
  return { text, value: result.structuredOutput, isError: result.isError === true };
}
