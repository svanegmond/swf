/**
 * The /pty WebSocket: `GET /pty?profile=<PtyProfile>&cols=<n>&rows=<n>` upgrades to one pty session, admin only.
 * Server to client: text frames of terminal output. Client to server: JSON `PtyClientMessage` text frames.
 * The server closes with `PTY_CLOSE.exit` (reason "exit <code>") when the program ends and `PTY_CLOSE.busy` when the session cap is full.
 */
export declare const PTY_PROFILES: readonly ["bv", "shell"];
export type PtyProfile = (typeof PTY_PROFILES)[number];
export type PtyClientMessage = {
    t: "input";
    data: string;
} | {
    t: "resize";
    cols: number;
    rows: number;
};
export declare const PTY_CLOSE: {
    readonly exit: 1000;
    readonly busy: 1013;
    readonly idle: 4000;
};
