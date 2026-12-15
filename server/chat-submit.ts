import { readFileSync, statSync } from "node:fs";
import type { UserInput } from "@earendil-works/pi-durable";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { imageLimits } from "@earendil-works/pi-durable/tools";
import { assertChatAttachmentPath, assertNoAttachmentPathLines, mimeTypeForChatImagePath } from "../shared/chat-attachments.ts";
import type { SubmitWireContent, UserSubmitPart } from "../shared/protocol.ts";
import { nodeImages } from "./images.ts";
import type { InputCaptures } from "./input-captures.ts";
import { getSkillsLibrary } from "./skills.ts";
import type { WorkspaceService } from "./workspace.ts";

export async function humanInput(workspace: WorkspaceService, captures: InputCaptures, skillsDir: string, content: SubmitWireContent): Promise<UserInput> {
  return getSkillsLibrary(skillsDir).expandInput(captures.redact(await resolveUserInput(workspace, content)));
}

/**
 * Turn a wire submit into pi-durable user input. Images are read from workspace files at submit time and fitted to the
 * default image limits (shrunk, never refused for size); one that cannot be decoded is refused here, since in the
 * transcript it would fail every later request. What fitting changed goes to the model as a text part after the image.
 */
async function resolveUserInput(workspace: WorkspaceService, content: SubmitWireContent): Promise<UserInput> {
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
    if (!statSync(abs).isFile()) throw new Error(`attachment not readable: ${path}`);
    const fitted = await fitImage(readFileSync(abs), mimeTypeForChatImagePath(path), imageLimits(undefined), await nodeImages());
    if (fitted.kind === "omitted") throw new Error(`attachment refused: ${path}: ${fitted.note}`);
    parts.push({ type: "image", data: fitted.image.data, mimeType: fitted.image.mimeType });
    if (fitted.notes.length > 0) parts.push({ type: "text", text: `[${path}: ${fitted.notes.join(" ")}]` });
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
