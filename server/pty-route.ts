import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { PTY_CLOSE, type PtyClientMessage } from "../shared/pty.ts";
import { isPtyProfile, PtyBusyError, ptySize, type PtySession, type PtyTable } from "./pty.ts";
import type { UpgradeRoute } from "./upgrade.ts";

const PTY_MAX_FRAME = 64 * 1024;
/** A client that stops reading must not make the server buffer without end: past this many queued bytes its session ends. */
const MAX_QUEUED = 4 * 1024 * 1024;
export type PtyRouteOptions = { maxQueued?: number };

/** The /pty route: admin only, no shell token. The table owns the sessions; this owns the socket for each. */
export function ptyRoute(table: PtyTable, options: PtyRouteOptions = {}): UpgradeRoute & { close(): void } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: PTY_MAX_FRAME });
  return {
    path: "/pty",
    role: "admin",
    accept(request: IncomingMessage, socket: Duplex, head: Buffer) {
      const query = new URL(request.url ?? "/", "http://x").searchParams;
      const profile = query.get("profile");
      if (!isPtyProfile(profile)) {
        socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        return void socket.destroy();
      }
      wss.handleUpgrade(request, socket, head, (ws) => serve(table, ws, options.maxQueued ?? MAX_QUEUED, profile, ptySize(query.get("cols"), 100), ptySize(query.get("rows"), 30)));
    },
    close() {
      table.dispose();
      wss.close();
    },
  };
}

function serve(table: PtyTable, ws: WebSocket, maxQueued: number, profile: "bv" | "shell", cols: number, rows: number): void {
  let session: PtySession;
  try {
    session = table.open(profile, cols, rows, {
      data: (chunk) => {
        if (ws.bufferedAmount > maxQueued) {
          session.close();
          return void ws.close(PTY_CLOSE.busy, "output backlog");
        }
        ws.send(chunk);
      },
      exit: (code) => ws.close(PTY_CLOSE.exit, `exit ${code}`),
      idle: () => ws.close(PTY_CLOSE.idle, "idle"),
    });
  } catch (error) {
    if (error instanceof PtyBusyError) return void ws.close(PTY_CLOSE.busy, error.message);
    return void ws.close(1011, "cannot start the program");
  }
  ws.on("message", (raw) => {
    let message: PtyClientMessage;
    try {
      message = JSON.parse(raw.toString()) as PtyClientMessage;
    } catch {
      return;
    }
    if (message.t === "input" && typeof message.data === "string") session.write(message.data);
    else if (message.t === "resize") session.resize(message.cols, message.rows);
  });
  ws.on("close", () => session.close());
  ws.on("error", () => session.close());
}
