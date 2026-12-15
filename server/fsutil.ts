import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Write `data` so a reader (or a crash) sees the old file or the new one, never half of it. */
export function atomicWrite(file: string, data: string | Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

export function atomicWriteJson(file: string, value: unknown): void {
  atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Parse a JSON file. A missing file reads as undefined; any other failure throws, naming the file. */
export function readJsonFile(file: string): unknown | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
}

/** For state the factory rewrites on its own: an unreadable file is reported and reads as absent, so the next write replaces it. */
export function readStateFile(file: string, report: (line: string) => void = console.error): unknown | undefined {
  try {
    return readJsonFile(file);
  } catch (error) {
    report(`${(error as Error).message}; ignoring it`);
    return undefined;
  }
}
