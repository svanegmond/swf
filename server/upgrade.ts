import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { CallerTokens } from "./shell-caller.ts";
import { bearerOf, check, keysConfigured, type Policy } from "./security.ts";

/**
 * One WebSocket route. It is only reached after `attachUpgrades` has checked Host, Origin and key, so a route
 * cannot forget to: `role` says who may open it, and `shellToken` whether a shell's SWF_TOKEN may stand in for a key.
 */
export type UpgradeRoute = {
  path: string;
  accept(request: IncomingMessage, socket: Duplex, head: Buffer, auth: { as: ConversationId | undefined }): void;
} & (
  /** Needs the admin key (SWF_KEY) configured and presented, so with no key the route is closed, not open. A shell token cannot open it: the type has no way to say so. */
  | { role: "admin" }
  /** Takes either key, or none when none is configured. A shell's SWF_TOKEN names its conversation and may stand in for a key, since that shell could read one anyway. */
  | { role: "any"; shellToken: boolean }
);

const refuse = (socket: Duplex, status: 401 | 403) => {
  socket.write(`HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : "Forbidden"}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
};

/** The only place the server accepts an upgrade: a path no route names is dropped, every named one is authorized here first. */
export function attachUpgrades(server: Server, policy: Policy, tokens: CallerTokens, routes: readonly UpgradeRoute[]): void {
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    const route = routes.find((candidate) => candidate.path === path);
    if (route === undefined) return void socket.destroy();
    const as = route.role === "any" && route.shellToken ? tokens.verify(bearerOf(request)) : undefined;
    const verdict = check(policy, request, as === undefined && keysConfigured(policy));
    if (!verdict.ok) return refuse(socket, verdict.status === 401 ? 401 : 403);
    if (route.role === "admin" && (policy.key === undefined || verdict.role !== "admin")) return refuse(socket, 403);
    route.accept(request, socket, head, { as });
  });
}
