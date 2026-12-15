/** How an edited past prompt is sent: rewrite the seat's mainline from there, or split off an edit branch and leave the source as it is. */
export type EditSend = "rewrite" | "branch";

/** Only a seat's current mainline can be rewound; a branch or a helper's conversation can only split. */
export function canRewrite(team: Record<string, number>, conv: number): boolean {
  return Object.values(team).includes(conv);
}

/** Cmd/Ctrl+Enter sends the default (rewrite where it is possible); Shift added splits. Other keys send nothing. */
export function editSendFor(event: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }, rewritable: boolean): EditSend | undefined {
  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return undefined;
  return rewritable && !event.shiftKey ? "rewrite" : "branch";
}
