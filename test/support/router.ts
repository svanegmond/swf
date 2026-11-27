import { Metrics } from "../../egress/metrics.mjs";
import { routesFor, snapshot } from "../../egress/snapshot.mjs";
import { validate } from "../../egress/state.mjs";
import { createUsage } from "../../egress/usage.mjs";
import { fixtureState } from "./egress-state.mjs";

type State = ReturnType<typeof validate>;

/** What `GET /routes` answers for an egressor of a router state. */
export function routerRoutes(state: State, egressor: string): { id: string; prefix: string; permissions: string[] }[] {
  return routesFor(snapshot(state, { metrics: new Metrics(), usage: createUsage(), oauth: { outcome: () => undefined } }), egressor);
}

/** The host-shaped state the router tests share, validated. */
export const hostState = () => validate(fixtureState());
