// Google Drive over the egress router's google-drive upstream. Each tool is registered only when the egressor's
// router grant holds the permission it needs (read, write, share); see _google.mjs.
// Nothing here deletes for good: trash is recoverable.
import { useGoogle } from "./_google.mjs";

const NATIVE = "application/vnd.google-apps.";
const OOXML = "application/vnd.openxmlformats-officedocument";

const SOURCE_TYPES = {
  csv: "text/csv", tsv: "text/tab-separated-values", xlsx: `${OOXML}.spreadsheetml.sheet`, xls: "application/vnd.ms-excel", ods: "application/vnd.oasis.opendocument.spreadsheet",
  docx: `${OOXML}.wordprocessingml.document`, doc: "application/msword", odt: "application/vnd.oasis.opendocument.text", rtf: "application/rtf", txt: "text/plain", html: "text/html", md: "text/markdown",
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", json: "application/json", zip: "application/zip",
};
/** What a file converts to when uploaded with convert. */
const CONVERTS_TO = { csv: "spreadsheet", tsv: "spreadsheet", xlsx: "spreadsheet", xls: "spreadsheet", ods: "spreadsheet", docx: "document", doc: "document", odt: "document", rtf: "document", txt: "document", html: "document", md: "document" };
/** What a Google-native file exports to, by native kind then format name. */
const EXPORTS = {
  spreadsheet: { xlsx: `${OOXML}.spreadsheetml.sheet`, csv: "text/csv", pdf: "application/pdf", ods: "application/vnd.oasis.opendocument.spreadsheet" },
  document: { docx: `${OOXML}.wordprocessingml.document`, pdf: "application/pdf", txt: "text/plain", md: "text/markdown", html: "text/html", odt: "application/vnd.oasis.opendocument.text" },
  presentation: { pptx: `${OOXML}.presentationml.presentation`, pdf: "application/pdf" },
};
const DEFAULT_FORMAT = { spreadsheet: "xlsx", document: "docx", presentation: "pptx" };
const FIELDS = "id,name,mimeType,size,modifiedTime,webViewLink,parents";
const FOLDER = `${NATIVE}folder`;
const DRIVE = "drive/v3";
const UPLOAD = "upload/drive/v3";

export default async (sdk) => {
  const { str, int, bool, opt } = sdk.schema;
  const host = sdk.host;
  if (!host) throw new Error("needs the host seam");
  const client = await useGoogle(host, "google-drive");
  const has = (permission) => client?.permissions.has(permission) ?? false;
  const google = (path, init) => client.json(`${DRIVE}/${path}`, init);
  const upload = (path, init) => client.json(`${UPLOAD}/${path}`, init);
  const raw = (path, init) => client.request(`${DRIVE}/${path}`, init);
  const text = (value) => (typeof value === "string" ? value : JSON.stringify(value, null, 2).slice(0, 20_000));
  const extension = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");
  const safeName = (name) => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^\.+/, "_") || "file";

  if (has("read")) {
    host.operation({
      name: "drive_search",
      description: "List Drive files and folders. Takes Drive query syntax, e.g. name contains 'report', mimeType = 'application/vnd.google-apps.spreadsheet', mimeType = 'application/vnd.google-apps.folder', or '<folder id>' in parents ('root' is My Drive). Each result lists its parents. Trashed items are left out.",
      args: { query: opt(str({ description: "Drive search query. Empty lists recent files." })), max: opt(int({ description: "How many, default 20, at most 100." })) },
      replay: "safe",
      run: async (args) => {
        const params = new URLSearchParams({ q: args.query ? `(${args.query}) and trashed = false` : "trashed = false", pageSize: String(Math.min(args.max ?? 20, 100)), orderBy: "modifiedTime desc", fields: `files(${FIELDS})` });
        return text((await google(`files?${params}`)).files);
      },
    });
    host.operation({
      name: "drive_save",
      description:
        "Save a Drive file into the workspace (up to 5 MB) and return its path. A Google Sheet, Doc or Slides file is exported: format xlsx or csv or pdf for a Sheet, docx or pdf or txt or md or html for a Doc, pptx or pdf for Slides. Other files are downloaded as they are.",
      args: {
        id: str({ description: "Drive file id." }),
        path: opt(str({ description: "Workspace path to write. Default drive/<name>.<format>." })),
        format: opt(str({ description: "Export format for a Google-native file. Default xlsx for a Sheet, docx for a Doc, pptx for Slides." })),
      },
      run: async (args) => {
        const meta = await google(`files/${encodeURIComponent(args.id)}?fields=id,name,mimeType,size`);
        let response;
        let ext = extension(meta.name);
        if (meta.mimeType.startsWith(NATIVE)) {
          const kind = meta.mimeType.slice(NATIVE.length);
          const formats = EXPORTS[kind];
          if (!formats) throw new Error(`A Google ${kind} cannot be saved as a file.`);
          ext = args.format ?? DEFAULT_FORMAT[kind];
          if (!formats[ext]) throw new Error(`A Google ${kind} exports as ${Object.keys(formats).join(", ")}, not ${ext}.`);
          response = await raw(`files/${encodeURIComponent(args.id)}/export?mimeType=${encodeURIComponent(formats[ext])}`);
        } else {
          if (Number(meta.size) > host.files.maxBytes) throw new Error(`${meta.name} is ${(Number(meta.size) / 1024 / 1024).toFixed(1)} MB; the limit is 5 MB.`);
          response = await raw(`files/${encodeURIComponent(args.id)}?alt=media`);
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        const base = safeName(meta.name).replace(/\.[^.]+$/, "");
        const path = args.path ?? `drive/${meta.mimeType.startsWith(NATIVE) ? `${base}.${ext}` : safeName(meta.name)}`;
        host.files.write(path, bytes);
        return text({ path, size: bytes.length, source: meta.name });
      },
    });
  }

  if (has("write")) {
    host.operation({
      name: "drive_upload",
      description:
        "Upload a workspace file (up to 5 MB; write it with a normal file write or bash first, not pages_create) to Drive and return its id and link. With convert, a csv, tsv, xlsx or xls becomes a Google Sheet and a docx, txt, html or md becomes a Google Doc. " +
        "To make an xlsx from data: write a csv, drive_upload with convert, then drive_save the result with format xlsx.",
      args: {
        path: str({ description: "Workspace path of the file." }),
        name: opt(str({ description: "Name in Drive. Default: the file's name." })),
        convert: opt(bool({ description: "Convert to the matching Google format (Sheet or Doc)." })),
        folder: opt(str({ description: "Id of the Drive folder to put it in. Default: My Drive." })),
      },
      run: async (args) => {
        const file = host.files.read(args.path);
        const ext = extension(file.filename);
        const metadata = { name: args.name ?? file.filename, ...(args.folder ? { parents: [args.folder] } : {}) };
        if (args.convert) {
          const kind = CONVERTS_TO[ext];
          if (!kind) throw new Error(`Cannot convert .${ext || "(no extension)"}. Convertible: ${Object.keys(CONVERTS_TO).join(", ")}.`);
          metadata.mimeType = `${NATIVE}${kind}`;
        }
        const boundary = `swf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
        const body = Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${SOURCE_TYPES[ext] ?? "application/octet-stream"}\r\n\r\n`),
          file.content,
          Buffer.from(`\r\n--${boundary}--`),
        ]);
        return text(await upload(`files?uploadType=multipart&fields=${FIELDS}`, { method: "POST", headers: { "content-type": `multipart/related; boundary=${boundary}` }, body }));
      },
    });
    host.operation({
      name: "drive_mkdir",
      description: "Create a Drive folder and return its id. Put it inside another folder with folder, else in My Drive.",
      args: { name: str({ description: "Folder name." }), folder: opt(str({ description: "Id of the parent folder. Default: My Drive." })) },
      run: async (args) => text(await google(`files?fields=${FIELDS}`, { method: "POST", body: JSON.stringify({ name: args.name, mimeType: FOLDER, ...(args.folder ? { parents: [args.folder] } : {}) }) })),
    });
    host.operation({
      name: "drive_move",
      // Needs the read permission too: finding the file's current parents, so it can remove them and really end up in
      // exactly one place, is a GET (drive read), not drive write. The operator's only Drive grant holds both.
      description: "Move a file or folder into another folder, rename it, or both. The old parent is removed, so it ends up in exactly one place.",
      args: { id: str({ description: "Drive file or folder id." }), folder: opt(str({ description: "Id of the destination folder, or root for My Drive." })), name: opt(str({ description: "New name." })) },
      run: async (args) => {
        if (!args.folder && !args.name) throw new Error("Give a folder to move into, a new name, or both.");
        const id = encodeURIComponent(args.id);
        const params = new URLSearchParams({ fields: FIELDS });
        if (args.folder) {
          const { parents = [] } = await google(`files/${id}?fields=parents`);
          params.set("addParents", args.folder);
          if (parents.length) params.set("removeParents", parents.join(","));
        }
        return text(await google(`files/${id}?${params}`, { method: "PATCH", body: JSON.stringify(args.name ? { name: args.name } : {}) }));
      },
    });
    host.operation({
      name: "drive_trash",
      description: "Move a file or folder to Drive's trash, or with restore take it back out. Trash keeps it for 30 days; nothing here deletes for good. A trashed folder takes what is inside it.",
      args: { id: str({ description: "Drive file or folder id." }), restore: opt(bool({ description: "Take it out of the trash instead." })) },
      run: async (args) => text(await google(`files/${encodeURIComponent(args.id)}?fields=${FIELDS}`, { method: "PATCH", body: JSON.stringify({ trashed: !args.restore }) })),
    });
  }

  if (has("share")) {
    host.operation({
      name: "drive_share",
      description:
        "Let someone open a Drive file and return its link. With an email, only that Google account can open it (no notification is sent). Without one, anyone who has the link can open it: only do that when the human asked for a link they can send to people.",
      args: { id: str({ description: "Drive file id." }), email: opt(str({ description: "Google account to share with. Omit for anyone with the link." })) },
      run: async (args) => {
        const permission = args.email ? { type: "user", role: "reader", emailAddress: args.email } : { type: "anyone", role: "reader" };
        // The query is pinned to exactly sendNotificationEmail=false: the router's share rule allows no other query.
        await google(`files/${encodeURIComponent(args.id)}/permissions?sendNotificationEmail=false`, { method: "POST", body: JSON.stringify(permission) });
        return text({ link: `https://drive.google.com/open?id=${encodeURIComponent(args.id)}`, canOpen: args.email ?? "anyone with the link" });
      },
    });
    host.operation({
      name: "drive_unshare",
      description: "Take back sharing: remove the anyone-with-the-link access, or one person's access when you give their email. The owner keeps the file.",
      args: { id: str({ description: "Drive file id." }), email: opt(str({ description: "Remove this person's access. Omit to remove link access." })) },
      run: async (args) => {
        const id = encodeURIComponent(args.id);
        const { permissions = [] } = await google(`files/${id}/permissions?fields=permissions(id,type,emailAddress,role)`);
        const target = permissions.filter((p) => p.role !== "owner" && (args.email ? p.emailAddress?.toLowerCase() === args.email.toLowerCase() : p.type === "anyone"));
        for (const permission of target) await google(`files/${id}/permissions/${encodeURIComponent(permission.id)}`, { method: "DELETE" });
        return text(target.length ? `Removed ${args.email ?? "link"} access (${target.length}).` : `Nobody to remove: ${args.email ?? "no link access"} was not shared.`);
      },
    });
  }

  return {
    name: "drive",
    title: "Google Drive",
    description: "Upload workspace files to Drive (converting csv or docx into a Sheet or Doc), save or export Drive files into the workspace (a Sheet as xlsx or csv), search, make folders, move, rename and trash, and share or unshare. Files up to 5 MB. Needs a router egressor with a Google grant.",
    extension: sdk.defineExtension({ name: "drive" }),
  };
};
