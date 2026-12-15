/**
 * The composer draft after a queued message is pulled back to be edited, and the range to select. An empty draft
 * becomes the message itself; a draft already being written keeps its text and gains the message on a new line, so
 * Edit never throws typing away.
 */
export function draftWithQueued(draft: string, queued: string): { draft: string; start: number; end: number } {
  if (draft === "") return { draft: queued, start: 0, end: queued.length };
  const start = draft.length + 1;
  return { draft: `${draft}\n${queued}`, start, end: start + queued.length };
}
