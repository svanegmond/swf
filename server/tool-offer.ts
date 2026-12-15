import type { Extension, RegistrySnapshot, ToolRegistration } from "@earendil-works/pi-durable";

/**
 * The tool set every agent's request carries, one list for all of them: the tools named in `offered` (`*` for every tool)
 * are declared to the model, and every other tool stays callable through `swf call` in a shell, where `swf ops` lists it.
 * A tool is declared by what the install says, never by who the agent is or what it did, so the block that heads each
 * cached prefix is byte-identical across seats and never changes mid-conversation.
 */
export function offerTools<T extends Extension>(extension: T, offered: readonly string[]): T {
  if (extension.tools === undefined) return extension;
  return { ...extension, tools: extension.tools.map((tool) => (offered.includes("*") || offered.includes(tool.name) ? tool : { ...tool, deferred: true as const })) };
}

/** The registered tools with these names, once each, in registration order. */
export function namedTools(registry: RegistrySnapshot, names: readonly string[]): ToolRegistration[] {
  const wanted = new Set(names);
  const seen = new Set<string>();
  return registry.tools().flatMap(({ tool }) => {
    if (!wanted.has(tool.name) || seen.has(tool.name)) return [];
    seen.add(tool.name);
    return [tool];
  });
}
