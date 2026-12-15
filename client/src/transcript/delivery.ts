/**
 * A room delivery's text, as `server/rooms.ts` writes it: one header line, then either the single post or, for a batch,
 * a "N posts" summary followed by one `pN From → To (qualifiers) [time]` block per post. Display only; the agent got the whole text.
 */
type DeliveryPost = {
  /** "Review → Interface"; empty when the text has no recognisable header. */
  from: string;
  /** Replies to someone else's post ("↳ p725") and "mentions all"; "mentions you" and "reply to your" are the common case and say nothing. */
  note?: string;
  /** ISO time. */
  at?: string;
  body: string;
  /** The post reached this agent (mention, mentions all, or a reply to it); false for the rest of a batch. */
  addressed: boolean;
};
type Delivery = { room: string; omitted: number; posts: DeliveryPost[] };

const HEADER = /^(#.+?) \[room [^\]]*?(?:, (\d{4}-[\d\-T:]+Z))?\] · (.*)$/;
const BATCH_SUMMARY = /^\d+ posts \(\d+ addressing you\)$/;
const POST_LINE = /^p\d+ (.*) \[(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)\]$/;
const OMITTED = /^\((\d+) earlier posts omitted\)$/;
const FOOTER = /\n*\(Multiple posts addressed you;[^)]*\)\s*$/;

function postOf(summary: string, at: string | undefined, body: string): DeliveryPost {
  const [, from = summary, qualifiers = ""] = summary.match(/^(.*?)(?: \(([^()]*)\))?$/) ?? [];
  const parts = qualifiers.split(", ").filter(Boolean);
  const notes = parts.flatMap((part) => {
    const reply = part.match(/^reply to (p\d+)$/);
    return reply ? [`↳ ${reply[1]}`] : part === "mentions all" ? [part] : [];
  });
  const addressed = parts.some((part) => part === "mentions you" || part === "mentions all" || part.startsWith("reply to your"));
  return { from, ...(notes.length ? { note: notes.join(", ") } : {}), ...(at ? { at } : {}), body: body.trim(), addressed };
}

export function parseDelivery(content: string): Delivery {
  const [first = "", ...rest] = content.split("\n");
  const head = first.match(HEADER);
  if (!head) return { room: "", omitted: 0, posts: [{ from: "", body: content.trim(), addressed: true }] };
  const [, room = "", at, summary = ""] = head;
  if (!BATCH_SUMMARY.test(summary)) return { room, omitted: 0, posts: [postOf(summary, at, rest.join("\n"))] };
  let omitted = 0;
  const posts: DeliveryPost[] = [];
  let open: { summary: string; at: string; lines: string[] } | undefined;
  const close = () => open && posts.push(postOf(open.summary, open.at, open.lines.join("\n").replace(FOOTER, "")));
  for (const line of rest) {
    const post = line.match(POST_LINE);
    if (post) {
      close();
      open = { summary: post[1]!, at: post[2]!, lines: [] };
    } else if (open) open.lines.push(line);
    else omitted = Number(line.match(OMITTED)?.[1] ?? omitted);
  }
  close();
  return { room, omitted, posts };
}
