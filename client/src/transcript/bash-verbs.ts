/** Commands that only shape, mark or wait: they never say what a bash call is for. */
const NOISE = new Set(["cd", "echo", "printf", "export", "head", "tail", "cut", "wc", "tr", "sort", "uniq", "which", "sleep", "true", "false", "set", "unset", "test", "exit", "return", "pwd", "read", "tee", "xargs"]);
/** Control words that open or close a compound command and carry no verb of their own. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "case", "esac", "in", "break", "continue", "{", "}", "(", ")", "!", "[", "[["]);
/** Prefixes that run the next word: the verb is that word. */
const WRAPPERS = new Set(["sudo", "env", "time", "nohup", "command", "exec", "builtin", "timeout"]);
/** Programs whose first word names the real action: `git diff`, `npm run`. */
const SUBCOMMANDS = new Set(["git", "npm", "npx", "bd", "swf", "gh", "docker", "pnpm", "yarn", "cargo", "go", "systemctl", "launchctl", "security"]);

/** Index just past the `)` that closes the `$(` whose `(` is at `open`; quotes and nested `$(` inside are skipped whole. */
function pastSubstitution(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") i++;
    else if (ch === "'") i = text.indexOf("'", i + 1) < 0 ? text.length : text.indexOf("'", i + 1);
    else if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "$" && text[i + 1] === "(") i = pastSubstitution(text, i + 1) - 1;
      }
    } else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return i + 1;
  }
  return text.length;
}

/**
 * Walks shell text one token at a time, calling `plain` for each character outside quotes and substitutions and
 * `kept` for text that belongs to a word as is (quoted text, `$(…)`). `plain` returns true when it consumed the character.
 */
function scan(text: string, plain: (ch: string, at: number) => boolean, kept: (chunk: string, raw: string) => void) {
  for (let i = 0; i < text.length; i++) {
    const from = i;
    const ch = text[i]!;
    let chunk = "";
    if (ch === "\\") chunk = text[++i] ?? "";
    else if (ch === "'") {
      const close = text.indexOf("'", i + 1);
      i = close < 0 ? text.length : close;
      chunk = text.slice(from + 1, i);
    } else if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") chunk += text[++i] ?? "";
        else if (text[i] === "$" && text[i + 1] === "(") {
          const end = pastSubstitution(text, i + 1);
          chunk += text.slice(i, end);
          i = end - 1;
        } else chunk += text[i];
      }
    } else if (ch === "$" && text[i + 1] === "(") {
      const end = pastSubstitution(text, i + 1);
      chunk = text.slice(i, end);
      i = end - 1;
    } else if (plain(ch, i)) continue;
    else chunk = ch;
    kept(chunk, text.slice(from, i + 1));
  }
}

/** Split a shell line into simple-command texts at unquoted `;`, `|`, `&` and newlines (`2>&1` and `&>` stay whole). Quotes are kept. */
function splitCommands(text: string): string[] {
  const out: string[] = [];
  let current = "";
  scan(
    text,
    (ch, at) => {
      if (ch !== ";" && ch !== "|" && ch !== "&" && ch !== "\n") return false;
      if (ch === "&" && (text[at - 1] === ">" || text[at + 1] === ">")) return false;
      out.push(current);
      current = "";
      return true;
    },
    (_, raw) => (current += raw),
  );
  out.push(current);
  return out.map((part) => part.trim()).filter(Boolean);
}

/** Words of one simple command; a quoted or `$(…)` word is one word. */
function words(command: string): string[] {
  const out: string[] = [];
  let current = "";
  scan(
    command,
    (ch) => {
      if (!/\s/.test(ch)) return false;
      if (current !== "") out.push(current);
      current = "";
      return true;
    },
    (chunk) => (current += chunk),
  );
  if (current !== "") out.push(current);
  return out;
}

/** The text of command substitutions in `text`, for a line that only assigns them: `NAME=$(date)` is a `date`. */
function substitutions(text: string): string[] {
  const out: string[] = [];
  for (let at = text.indexOf("$("); at >= 0; at = text.indexOf("$(", at + 2)) {
    let depth = 1;
    let end = at + 2;
    while (end < text.length && depth > 0) {
      if (text[end] === "(") depth++;
      else if (text[end] === ")") depth--;
      end++;
    }
    out.push(text.slice(at + 2, end - 1));
  }
  return out;
}

/** Drop here-document bodies: they are another language's source, not commands. */
function withoutHeredocs(text: string): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  let end: string | undefined;
  for (const line of lines) {
    if (end !== undefined) {
      if (line.trim() === end) end = undefined;
      continue;
    }
    kept.push(line);
    const heredoc = /<<-?\s*(['"]?)([A-Za-z_][\w]*)\1/.exec(line);
    if (heredoc) end = heredoc[2];
  }
  return kept.join("\n");
}

/** A program's words with its leading global options removed (`git -C dir -c k=v diff` is `diff`). */
function withoutOptions(rest: string[]): string[] {
  let at = 0;
  while (rest[at]?.startsWith("-")) at += rest[at] === "-C" || rest[at] === "-c" ? 2 : 1;
  return rest.slice(at);
}

function verbOf(command: string, depth: number): string | undefined {
  let list = words(command.replace(/^[({\s]+/, ""));
  while (list[0] !== undefined && (/^(?:\d*[<>]|&>)/.test(list[0]) || KEYWORDS.has(list[0]))) {
    if (list[0] === "[" || list[0] === "[[") return undefined; // a test, not a command
    list = list.slice(/^(?:\d*[<>]+|&>)$/.test(list[0]) ? 2 : 1); // a bare `<` takes the next word as its file
  }
  let assignments = 0;
  while (list[0] !== undefined && /^[A-Za-z_]\w*\+?=/.test(list[0])) {
    list = list.slice(1);
    assignments++;
  }
  if (list[0] === "for") return undefined;
  while (list[0] !== undefined && WRAPPERS.has(list[0])) {
    const wrapper = list[0];
    list = list.slice(1);
    if (wrapper === "timeout") list = list.slice(1);
    while (list[0] !== undefined && (list[0].startsWith("-") || /^[A-Za-z_]\w*=/.test(list[0]))) list = list.slice(list[0] === "-u" ? 2 : 1);
  }
  if (assignments > 0 && list[0] === undefined) return undefined;
  const program = list[0];
  if (program === undefined || program === "") return undefined;
  const name = program.replace(/[)}]+$/, "").slice(program.lastIndexOf("/") + 1);
  if (name === "" || NOISE.has(name) || KEYWORDS.has(name) || !/^[\w.+][\w.+-]*$/.test(name)) return undefined;
  if (depth > 3) return name;
  if (SUBCOMMANDS.has(name)) {
    const sub = withoutOptions(list.slice(1)).find((word) => !word.startsWith("-") && !word.includes("="));
    if (sub !== undefined && /^[a-z][\w-]*$/.test(sub)) return `${name} ${sub}`;
  }
  return name;
}

/**
 * What a bash call runs, as the verbs of its commands in first-appearance order, without the noise
 * (`cd`, `echo`, `export`, `head`, `cut`…), the here-document bodies and the arguments.
 * A line that only assigns a command substitution (`TOK=$(cat file)`) shows that command. Empty when nothing is left.
 */
function bashVerbs(command: string, depth = 0): string[] {
  const verbs: string[] = [];
  for (const simple of splitCommands(withoutHeredocs(command))) {
    const verb = verbOf(simple, depth);
    if (verb !== undefined) verbs.push(verb);
    else if (depth < 3 && /^(?:export\s+)?[A-Za-z_]\w*=/.test(simple)) for (const inner of substitutions(simple)) verbs.push(...bashVerbs(inner, depth + 1));
  }
  return [...new Set(verbs)];
}

type CallLike = { name?: string; arguments?: unknown };

/** The verbs of a bash call, or undefined for another tool, a call without a command, or one that is all noise. */
export function callVerbs(call: CallLike): string[] | undefined {
  const command = call.name === "bash" && call.arguments !== null && typeof call.arguments === "object" ? (call.arguments as { command?: unknown }).command : undefined;
  const verbs = typeof command === "string" ? bashVerbs(command) : [];
  return verbs.length > 0 ? verbs : undefined;
}

/**
 * What a run of tool calls did, for the collapsed group headline: each tool name once, bash calls spelled by their verbs,
 * In first-appearance order.
 */
export function toolRunLabels(calls: readonly CallLike[]): string[] {
  const labels = new Set<string>();
  for (const call of calls) for (const label of callVerbs(call) ?? [call.name ?? "tool"]) labels.add(label);
  return [...labels];
}
