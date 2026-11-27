import type { Message } from "@earendil-works/pi-ai";

export function textOf(message: Message | undefined): string {
  const content = message?.content ?? [];
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}
