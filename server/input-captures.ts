import type { UserInput } from "@earendil-works/pi-durable";

/**
 * A pattern an extension asks swf to lift out of what the human types, before the text reaches the transcript.
 * A credential pasted into chat is then never an entry, never in the model's context, and never in a WS frame.
 */
export type InputCapture = {
  /** Unique across extensions, e.g. "gmail.authCode". Named in the placeholder the transcript shows. */
  name: string;
  /** Capture group 1 is the secret when the pattern has one, else the whole match. Flags g and d are added. */
  match: RegExp;
  /** A settings key (e.g. "extensionSettings.gmail.clientSecret") to write the value to. Without it the value waits for `take`. */
  saveTo?: string;
  /** The capture is looked for only while this returns true, so an unrelated `code=` is left alone. Default: always. */
  while?: () => boolean;
};

type Entry = InputCapture & { regex: RegExp };

export class InputCaptures {
  readonly #entries: Entry[] = [];
  readonly #held = new Map<string, string>();
  readonly #save: (key: string, value: string) => void;

  constructor(save: (key: string, value: string) => void) {
    this.#save = save;
  }

  add(capture: InputCapture): void {
    if (this.#entries.some((entry) => entry.name === capture.name)) throw new Error(`input capture ${capture.name} already exists`);
    const flags = new Set(capture.match.flags);
    flags.add("g").add("d");
    this.#entries.push({ ...capture, regex: new RegExp(capture.match.source, [...flags].join("")) });
  }

  /** The newest value captured under `name`, once. A restart forgets it. */
  take(name: string): string | undefined {
    const value = this.#held.get(name);
    this.#held.delete(name);
    return value;
  }

  /** The input with every active capture replaced by `[captured: name]`; values are saved or held as a side effect. */
  redact(input: UserInput): UserInput {
    const active = this.#entries.filter((entry) => entry.while?.() ?? true);
    if (active.length === 0) return input;
    if (typeof input === "string") return this.#redactText(input, active);
    return input.map((part) => (part.type === "text" ? { ...part, text: this.#redactText(part.text, active) } : part));
  }

  #redactText(text: string, active: Entry[]): string {
    for (const entry of active) {
      const spans: { start: number; end: number; value: string }[] = [];
      for (const match of text.matchAll(entry.regex)) {
        const [start, end] = match.indices![match.length > 1 ? 1 : 0] ?? [];
        if (start === undefined || end === undefined) continue;
        spans.push({ start, end, value: text.slice(start, end) });
      }
      if (spans.length === 0) continue;
      const newest = spans[spans.length - 1]!.value;
      if (entry.saveTo) this.#save(entry.saveTo, newest);
      else this.#held.set(entry.name, newest);
      for (const span of spans.reverse()) text = `${text.slice(0, span.start)}[captured: ${entry.name}]${text.slice(span.end)}`;
    }
    return text;
  }
}
