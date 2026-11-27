/** Chat images are workspace files; the server assembles vision blocks at submit. */

import type { ChatSubmitPayload } from "../../shared/protocol.ts";
import {
  CHAT_IMAGE_PATH,
  MAX_CHAT_IMAGE_BYTES,
  CHAT_IMAGE_POLICY,
  mimeTypeForChatImagePath,
  assertChatAttachmentPath,
  assertNoAttachmentPathLines,
} from "../../shared/chat-attachments.ts";

export {
  CHAT_IMAGE_PATH,
  MAX_CHAT_IMAGE_BYTES,
  CHAT_IMAGE_POLICY,
  mimeTypeForChatImagePath,
  assertChatAttachmentPath,
};

const ID = /^[A-Za-z0-9_-]{8,64}$/;

export type ChatImagePlan = { ok: true; path: string; name: string } | { ok: false; reason: string };

export function createChatAttachmentId(random: Pick<Crypto, "getRandomValues"> = crypto): string {
  const bytes = random.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function planChatImage(file: { name: string; size: number; head: Uint8Array }, id: string): ChatImagePlan {
  const name = displayName(file.name);
  if (!ID.test(id)) return { ok: false, reason: "bad attachment id" };
  if (file.size <= 0) return { ok: false, reason: `${name} is empty. Attach ${CHAT_IMAGE_POLICY}.` };
  if (file.size > MAX_CHAT_IMAGE_BYTES) return { ok: false, reason: `${name} is too large. Attach ${CHAT_IMAGE_POLICY}.` };
  const ext = sniff(file.head);
  if (!ext) return { ok: false, reason: `${name} is not an image. Attach ${CHAT_IMAGE_POLICY}.` };
  return { ok: true, path: `attachments/${id}.${ext}`, name };
}

/** Composer submit payload: text and paths only; no image bytes on the wire. */
export function buildChatSubmit(text: string, paths: readonly string[]): ChatSubmitPayload {
  for (const path of paths) assertChatAttachmentPath(path);
  const body = text.trim();
  assertNoAttachmentPathLines(body);
  if (body === "" && paths.length === 0) throw new Error("empty submit");
  return { text: body, ...(paths.length > 0 ? { attachments: [...paths] } : {}) };
}

function displayName(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").filter(Boolean).pop()?.trim() ?? "";
  if (base === "" || base === "." || base === "..") return "image";
  return base.slice(0, 120);
}

function sniff(head: Uint8Array): "png" | "jpg" | "gif" | "webp" | undefined {
  if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return "png";
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (head.length >= 6 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38 && (head[4] === 0x37 || head[4] === 0x39) && head[5] === 0x61) return "gif";
  if (
    head.length >= 12 &&
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50
  ) {
    return "webp";
  }
  return undefined;
}
