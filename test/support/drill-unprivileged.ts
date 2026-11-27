import { PagesService } from "../../server/pages.ts";

const uid = Number(process.env.DRILL_UID);
const dir = process.env.DRILL_DIR;
const input = JSON.parse(process.env.DRILL_INPUT ?? "{}") as { path?: string; depth?: number; limit?: number };
if (!dir || !Number.isInteger(uid)) throw new Error("drill child missing dir or uid");
if (process.setuid === undefined) throw new Error("setuid is unavailable");
process.setuid(uid);
try {
  const drill = new PagesService(dir).drill(input);
  process.stdout.write(JSON.stringify({ truncated: drill.truncated === true, paths: drill.entries.map((entry) => entry.path) }));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stdout.write(JSON.stringify({ message }));
}
