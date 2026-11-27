/** Chat image policy shared by the composer, submit resolver, and workspace upload. */

export const MAX_CHAT_IMAGE_BYTES = 1_500_000;
export const CHAT_IMAGE_POLICY = "png, jpeg, gif, or webp, at most 1.5 MB";
export const CHAT_IMAGE_PATH = /^attachments\/[A-Za-z0-9_-]{8,64}\.(png|jpg|gif|webp)$/;

export function assertChatAttachmentPath(path: string): void {
  if (!CHAT_IMAGE_PATH.test(path)) throw new Error("refused attachment path");
}

/** Path-as-text vision was removed; attachment paths belong in `attachments`, not message text. */
export function assertNoAttachmentPathLines(text: string): void {
  if (text.split("\n").some((line) => CHAT_IMAGE_PATH.test(line.trim()))) {
    throw new Error("attachment paths in text are not supported; attach images in the composer");
  }
}

/** Hide retired path-as-text lines when rendering old transcript rows. */
export function stripAttachmentPathLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => !CHAT_IMAGE_PATH.test(line.trim()))
    .join("\n")
    .trim();
}

export function mimeTypeForChatImagePath(path: string): string {
  assertChatAttachmentPath(path);
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
  if (path.endsWith(".gif")) return "image/gif";
  if (path.endsWith(".webp")) return "image/webp";
  throw new Error("refused attachment path");
}
