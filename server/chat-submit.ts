import { readFileSync, statSync } from "node:fs";
import type { UserInput } from "@earendil-works/pi-durable";
import { assertChatAttachmentPath, assertNoAttachmentPathLines, MAX_CHAT_IMAGE_BYTES, mimeTypeForChatImagePath } from "../shared/chat-attachments.ts";
import type { SubmitWireContent, UserSubmitPart } from "../shared/protocol.ts";
import type { InputCaptures } from "./input-captures.ts";
import { getSkillsLibrary } from "./skills.ts";
import type { WorkspaceService } from "./workspace.ts";

export function humanInput(workspace: WorkspaceService, captures: InputCaptures, skillsDir: string, content: SubmitWireContent): UserInput {
  return getSkillsLibrary(skillsDir).expandInput(captures.redact(resolveUserInput(workspace, content)));
}

/** Turn a wire submit into pi-durable user input. Images are read from workspace files at submit time. */
export function resolveUserInput(workspace: WorkspaceService, content: SubmitWireContent): UserInput {
  if (typeof content === "string") {
    const text = content.trim();
    if (text === "") throw new Error("empty submit");
    assertNoAttachmentPathLines(text);
    return text;
  }
  if (Array.isArray(content)) return partsToInput(assertParts(content));
  const text = content.text.trim();
  assertNoAttachmentPathLines(text);
  const paths = content.attachments ?? [];
  if (text === "" && paths.length === 0) throw new Error("empty submit");
  const parts: UserSubmitPart[] = [];
  if (text !== "") parts.push({ type: "text", text });
  for (const path of paths) {
    assertChatAttachmentPath(path);
    const { abs } = workspace.resolvePath(path);
    const stat = statSync(abs);
    if (!stat.isFile()) throw new Error(`attachment not readable: ${path}`);
    if (stat.size > MAX_CHAT_IMAGE_BYTES) throw new Error(`attachment too large: ${path}`);
    const bytes = readFileSync(abs);
    parts.push({
      type: "image",
      data: bytes.toString("base64"),
      mimeType: mimeTypeForChatImagePath(path),
    });
  }
  if (parts.length === 1 && parts[0]!.type === "text") return parts[0]!.text;
  return partsToInput(parts);
}

function assertParts(parts: UserSubmitPart[]): UserSubmitPart[] {
  for (const part of parts) {
    if (part.type === "text") assertNoAttachmentPathLines(part.text);
  }
  return parts;
}

function partsToInput(parts: UserSubmitPart[]): UserInput {
  if (parts.length === 0) throw new Error("empty submit");
  if (parts.length === 1 && parts[0]!.type === "text") return parts[0]!.text;
  return parts;
}
