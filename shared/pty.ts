/**
 * The /pty WebSocket: `GET /pty?profile=<PtyProfile>&cols=<n>&rows=<n>` upgrades to one pty session, admin only.
 * Server to client: text frames of terminal output. Client to server: JSON `PtyClientMessage` text frames.
 * The server closes with `PTY_CLOSE.exit` (reason "exit <code>") when the program ends and `PTY_CLOSE.busy` when the session cap is full.
 */
export const PTY_PROFILES = ["bv", "shell"] as const;
export type PtyProfile = (typeof PTY_PROFILES)[number];

export type PtyClientMessage = { t: "input"; data: string } | { t: "resize"; cols: number; rows: number };

export const PTY_CLOSE = { exit: 1000, busy: 1013, idle: 4000 } as const;
