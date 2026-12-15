/** Chat image policy shared by the composer, submit resolver, and workspace upload. */
export declare const CHAT_IMAGE_POLICY = "png, jpeg, gif, or webp";
export declare function assertChatAttachmentPath(path: string): void;
/** Path-as-text vision was removed; attachment paths belong in `attachments`, not message text. */
export declare function assertNoAttachmentPathLines(text: string): void;
/** Hide retired path-as-text lines when rendering old transcript rows. */
export declare function stripAttachmentPathLines(text: string): string;
export declare function mimeTypeForChatImagePath(path: string): string;
