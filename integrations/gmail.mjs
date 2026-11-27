// Gmail over the egress router's google-gmail upstream. Each tool is registered only when the egressor's router grant
// holds the permission it needs (read, label, drafts, send); see _google.mjs.
import { useGoogle } from "./_google.mjs";

// Gmail's own system labels carry no custom name to resolve, so gmail_add_labels/gmail_remove_labels can act on
// them without the extra read call that resolving a custom label name needs (see labelIds below).
const SYSTEM_LABELS = new Set(["INBOX", "SENT", "DRAFT", "TRASH", "SPAM", "STARRED", "UNREAD", "IMPORTANT", "CATEGORY_PERSONAL", "CATEGORY_SOCIAL", "CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_FORUMS"]);
const GMAIL = "gmail/v1/users/me";

export default async (sdk) => {
  const { str, int, opt, arr } = sdk.schema;
  const host = sdk.host;
  if (!host) throw new Error("needs the host seam");
  const client = await useGoogle(host, "google-gmail");
  const has = (permission) => client?.permissions.has(permission) ?? false;
  const google = (path, init) => client.json(`${GMAIL}/${path}`, init);

  const text = (value) => (typeof value === "string" ? value : JSON.stringify(value, null, 2).slice(0, 20_000));
  const header = (message, name) => message.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
  const b64 = (data) => Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const b64urlBytes = (data) => Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const b64url = (data) => Buffer.from(data).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  function bodyText(part) {
    if (!part) return "";
    if (part.mimeType === "text/plain" && part.body?.data) return b64(part.body.data);
    for (const child of part.parts ?? []) {
      const found = bodyText(child);
      if (found) return found;
    }
    return part.mimeType === "text/html" && part.body?.data ? b64(part.body.data).replace(/<(style|script)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
  }

  function attachmentsOf(part, found = []) {
    if (part?.filename && part.body?.attachmentId) found.push({ filename: part.filename, mimeType: part.mimeType, size: part.body.size, attachmentId: part.body.attachmentId });
    for (const child of part?.parts ?? []) attachmentsOf(child, found);
    return found;
  }

  const safeName = (name) => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^\.+/, "_") || "attachment";
  const MB = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

  // Resolving a custom label name to an id needs GET labels, which is a read call: a client holding only the label
  // permission (no read) can still act on Gmail's own system labels (STARRED, INBOX, ...) but not on a custom label name.
  async function labelIds(names) {
    if (names.every((name) => SYSTEM_LABELS.has(name.toUpperCase()))) return names.map((name) => name.toUpperCase());
    const { labels } = await google("labels");
    const byName = new Map(labels.flatMap((label) => [[label.name.toLowerCase(), label.id], [label.id.toLowerCase(), label.id]]));
    return names.map((name) => {
      const id = byName.get(name.toLowerCase());
      if (!id) throw new Error(`No label "${name}". Known: ${labels.map((label) => label.name).join(", ")}. gmail_labels can create one.`);
      return id;
    });
  }

  async function modify(args, direction) {
    const ids = await labelIds(args.labels);
    await google("messages/batchModify", { method: "POST", body: JSON.stringify({ ids: args.ids, [direction]: ids }) });
    return text(`${direction === "addLabelIds" ? "Added" : "Removed"} ${args.labels.join(", ")} on ${args.ids.length} message(s).`);
  }

  const noBreaks = (name, value) => {
    if (/[\r\n]/.test(value)) throw new Error(`${name} must be one line`);
    return value;
  };

  // Builds the raw RFC 822 message shared by gmail_send and gmail_draft. With replyTo, the recipient, subject and
  // thread come from the original message (a read call: see the module note above on crossing permissions).
  async function compose(args) {
    let { to, subject } = args;
    let threadId;
    const reply = {};
    if (args.replyTo) {
      if (args.to || args.subject) throw new Error("With replyTo the recipient and subject come from the original message; omit to and subject.");
      const original = await google(`messages/${encodeURIComponent(args.replyTo)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Reply-To`);
      threadId = original.threadId;
      to = header(original, "Reply-To") || header(original, "From");
      subject = `Re: ${header(original, "Subject").replace(/^(re:\s*)+/i, "")}`;
      const messageId = header(original, "Message-ID");
      if (messageId) Object.assign(reply, { inReplyTo: messageId, references: [header(original, "References"), messageId].filter(Boolean).join(" ") });
    } else if (!to || !subject) {
      throw new Error("to and subject are required unless replyTo is given.");
    }
    const files = (args.attachments ?? []).map((path) => host.files.read(path));
    const total = files.reduce((sum, file) => sum + file.content.length, 0);
    if (total > host.files.maxBytes) throw new Error(`Attachments total ${MB(total)}; the limit is ${MB(host.files.maxBytes)}. Upload to Drive and send a link instead.`);
    const raw = await sdk.mail.compose({ to: noBreaks("to", to), ...(args.cc ? { cc: noBreaks("cc", args.cc) } : {}), subject: noBreaks("subject", subject), text: args.body, ...reply, attachments: files });
    return { to, raw: b64url(raw), threadId, attachmentCount: files.length };
  }

  const idsParam = arr(str(), { description: "Message ids from gmail_search, at most 100." });
  const labelsParam = arr(str(), { description: "Label names or ids, e.g. UNREAD, INBOX, STARRED, TRASH, SPAM or a name from gmail_labels." });

  if (has("read")) {
    host.operation({
      name: "gmail_search",
      description: "Search messages with Gmail query syntax, e.g. `in:inbox is:unread`, `from:ann newer_than:7d`. Returns id, thread, from, subject, date, snippet and labels.",
      args: { query: opt(str({ description: "Gmail search query. Empty lists recent mail." })), max: opt(int({ description: "How many, default 20, at most 50." })) },
      replay: "safe",
      run: async (args) => {
        const params = new URLSearchParams({ maxResults: String(Math.min(args.max ?? 20, 50)), ...(args.query ? { q: args.query } : {}) });
        const { messages = [] } = await google(`messages?${params}`);
        const rows = await Promise.all(
          messages.map(async ({ id }) => {
            const message = await google(`messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
            return { id, threadId: message.threadId, from: header(message, "From"), subject: header(message, "Subject"), date: header(message, "Date"), snippet: message.snippet, labels: message.labelIds };
          }),
        );
        return text(rows);
      },
    });
    host.operation({
      name: "gmail_read",
      description: "Read one message: headers, plain-text body and a list of its attachments (use gmail_save_attachment to get one as a file).",
      args: { id: str({ description: "Message id from gmail_search." }) },
      replay: "safe",
      run: async (args) => {
        const message = await google(`messages/${encodeURIComponent(args.id)}?format=full`);
        const headers = Object.fromEntries(["From", "To", "Cc", "Subject", "Date", "Message-ID"].map((name) => [name, header(message, name)]).filter(([, value]) => value));
        const attachments = attachmentsOf(message.payload).map(({ filename, mimeType, size }) => ({ filename, mimeType, size }));
        return text({ id: message.id, threadId: message.threadId, labels: message.labelIds, ...headers, body: bodyText(message.payload).slice(0, 20_000), ...(attachments.length ? { attachments } : {}) });
      },
    });
    host.operation({
      name: "gmail_save_attachment",
      description: "Save one attachment of a message to a workspace file (up to 5 MB) and return its path. The bytes are not read into the conversation; open the file with read, or attach it elsewhere.",
      args: {
        id: str({ description: "Message id." }),
        filename: str({ description: "Attachment filename as listed by gmail_read." }),
        path: opt(str({ description: "Workspace path to write. Default attachments/<message id>/<filename>." })),
      },
      run: async (args) => {
        const message = await google(`messages/${encodeURIComponent(args.id)}?format=full`);
        const found = attachmentsOf(message.payload).find((attachment) => attachment.filename === args.filename);
        if (!found) throw new Error(`No attachment named "${args.filename}". It has: ${attachmentsOf(message.payload).map((a) => a.filename).join(", ") || "none"}.`);
        if (found.size > host.files.maxBytes) throw new Error(`${found.filename} is ${MB(found.size)}; the limit is ${MB(host.files.maxBytes)}.`);
        const { data } = await google(`messages/${encodeURIComponent(args.id)}/attachments/${encodeURIComponent(found.attachmentId)}`);
        const path = args.path ?? `attachments/${args.id}/${safeName(found.filename)}`;
        host.files.write(path, b64urlBytes(data));
        return text({ path, mimeType: found.mimeType, size: found.size });
      },
    });
    host.operation({
      name: "gmail_labels",
      description: "List labels: name, id and type.",
      args: {},
      run: async () => {
        const { labels } = await google("labels");
        return text(labels.map(({ id, name, type }) => ({ id, name, type })));
      },
    });
  }

  if (has("label")) {
    host.operation({
      name: "gmail_add_labels",
      description: "Add labels to messages: STARRED to star, TRASH to trash, SPAM to mark spam, UNREAD to mark unread, or any label from gmail_labels.",
      args: { ids: idsParam, labels: labelsParam },
      replay: "safe",
      run: (args) => modify(args, "addLabelIds"),
    });
    host.operation({
      name: "gmail_remove_labels",
      description: "Remove labels from messages: UNREAD to mark read, INBOX to archive, STARRED to unstar, TRASH to restore.",
      args: { ids: idsParam, labels: labelsParam },
      replay: "safe",
      run: (args) => modify(args, "removeLabelIds"),
    });
    host.operation({
      name: "gmail_create_label",
      description: "Create a label and return its id. Gmail folders are labels: a label plus gmail_remove_labels INBOX moves a message into it.",
      args: { name: str({ description: "Label name." }) },
      run: async (args) => text(await google("labels", { method: "POST", body: JSON.stringify({ name: args.name, labelListVisibility: "labelShow", messageListVisibility: "show" }) })),
    });
  }

  if (has("drafts")) {
    host.operation({
      name: "gmail_draft",
      description:
        "Create or, with id, update a draft. To draft a reply give replyTo (its id): the recipient and subject are then taken from that message, and you must not give them. " +
        "Attachments are workspace file paths, 5 MB in total at most.",
      args: {
        id: opt(str({ description: "Draft id from gmail_drafts, to update it instead of creating a new one." })),
        body: str({ description: "Plain-text body." }),
        replyTo: opt(str({ description: "Id of the message being answered. Sets the thread, recipient and subject." })),
        to: opt(str({ description: "Recipient addresses, comma separated. Required unless replyTo." })),
        subject: opt(str({ description: "Subject, one line. Required unless replyTo." })),
        cc: opt(str({ description: "Cc addresses, comma separated." })),
        attachments: opt(arr(str(), { description: "Workspace paths of files to attach." })),
      },
      run: async (args) => {
        const { to, raw, threadId, attachmentCount } = await compose(args);
        const body = JSON.stringify({ message: { raw, ...(threadId ? { threadId } : {}) } });
        const draft = args.id ? await google(`drafts/${encodeURIComponent(args.id)}`, { method: "PUT", body }) : await google("drafts", { method: "POST", body });
        return text(`Draft ${draft.id} to ${to}${attachmentCount ? ` with ${attachmentCount} attachment(s)` : ""}.`);
      },
    });
    host.operation({
      name: "gmail_drafts",
      description: "List drafts, or with id read one (headers and plain-text body).",
      args: { id: opt(str({ description: "Draft id to read. Omit to list." })) },
      replay: "safe",
      run: async (args) => {
        if (!args.id) {
          const { drafts = [] } = await google("drafts");
          return text(drafts.map(({ id, message }) => ({ id, messageId: message?.id, threadId: message?.threadId })));
        }
        const draft = await google(`drafts/${encodeURIComponent(args.id)}?format=full`);
        const headers = Object.fromEntries(["To", "Cc", "Subject"].map((name) => [name, header(draft.message, name)]).filter(([, value]) => value));
        return text({ id: draft.id, ...headers, body: bodyText(draft.message.payload).slice(0, 20_000) });
      },
    });
  }

  if (has("send")) {
    host.operation({
      name: "gmail_send",
      description:
        "Send an email from the human's account. It cannot be undone. To answer a message give replyTo (its id): the recipient and the subject are then taken from that message so the reply threads, and you must not give them. " +
        "Attachments are workspace file paths, 5 MB in total at most. Over 2 MB prefer drive_upload, drive_share and a link in the body.",
      args: {
        body: str({ description: "Plain-text body." }),
        replyTo: opt(str({ description: "Id of the message being answered. Sets the thread, recipient and subject." })),
        to: opt(str({ description: "Recipient addresses, comma separated. Required unless replyTo." })),
        subject: opt(str({ description: "Subject, one line. Required unless replyTo." })),
        cc: opt(str({ description: "Cc addresses, comma separated." })),
        attachments: opt(arr(str(), { description: "Workspace paths of files to attach." })),
      },
      run: async (args) => {
        const { to, raw, threadId, attachmentCount } = await compose(args);
        const sent = await google("messages/send", { method: "POST", body: JSON.stringify({ raw, ...(threadId ? { threadId } : {}) }) });
        return text(`Sent to ${to}${attachmentCount ? ` with ${attachmentCount} attachment(s)` : ""}. Message id ${sent.id}, thread ${sent.threadId}.`);
      },
    });
  }

  return {
    name: "gmail",
    title: "Gmail",
    description: "Search, read, label, draft, archive, trash and send Gmail, with attachments up to 5 MB, through the egress router. Needs a router egressor with a Google grant.",
    extension: sdk.defineExtension({ name: "gmail" }),
  };
};
