/**
 * Cursor subscription models for the factory via @caph42/pi-cursor-provider (Phase 1: stored OAuth only).
 */
import { createHash } from "node:crypto";
import type { Model, Provider } from "@earendil-works/pi-ai";
import { login as cursorLogin, refresh as cursorRefresh, resolveAccessToken } from "./cursor/caph42/auth.ts";
import { AGENT } from "./cursor/caph42/client.ts";
import { hiddenPatterns, showAllModels, visible } from "./cursor/caph42/config.ts";
import { limitsForCatalogue } from "./cursor/caph42/limits.ts";
import { piModelConfigs, planCovered, usable } from "./cursor/caph42/models.ts";
import { streamCursor } from "./cursor/caph42/pi-stream.ts";
import { planCoverage } from "./cursor/caph42/usage.ts";

export const CURSOR_PROVIDER_ID = "cursor";

type CursorModel = Model<"cursor-run">;

const catalogs = new Map<string, { models: CursorModel[]; paid?: Set<string> }>();

function credentialKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function buildCursorProvider(): Provider<"cursor-run"> {
  let offered: CursorModel[] = [];
  let offeredPaid: Set<string> | undefined;

  const planFilter = (models: readonly CursorModel[]): CursorModel[] => {
    const paid = offeredPaid;
    if (!paid || showAllModels()) return [...models];
    const kept = models.filter((model) => paid.has(model.id));
    return kept.length ? [...kept] : [...models];
  };

  return {
    id: CURSOR_PROVIDER_ID,
    name: "Cursor",
    baseUrl: AGENT,
    getModels: () => visible(planFilter(offered), hiddenPatterns()),
    filterModels: (models) => visible(planFilter(models as CursorModel[]), hiddenPatterns()),
    auth: {
      oauth: {
        name: "Cursor",
        isSubscription: true,
        login: async (interaction) => ({
          ...(await cursorLogin({
            onAuth: (info) => interaction.notify({ type: "auth_url", ...info }),
            onDeviceCode: (info) => interaction.notify({ type: "device_code", ...info }),
            onSelect: (prompt) => interaction.prompt({ type: "select", ...prompt }),
            onPrompt: (prompt) => interaction.prompt({ type: "text", ...prompt }),
            onProgress: (message) => interaction.notify({ type: "progress", message }),
            signal: interaction.signal,
          })),
          type: "oauth",
        }),
        refresh: async (credential, signal) => ({ ...(await cursorRefresh(credential, signal)), type: "oauth" }),
        toAuth: async (credential) => ({ apiKey: credential.access }),
      },
    },
    refreshModels: async (ctx) => {
      if (ctx.signal.aborted) return;
      if (!offered.length && ctx.stored) {
        const cached = ctx.stored.models.filter(
          (model): model is CursorModel =>
            model.provider === CURSOR_PROVIDER_ID && model.api === "cursor-run" && (model.type === undefined || model.type === "chat"),
        );
        if (cached.length) await ctx.publish({ update: () => { offered = cached; } });
      }
      const hinted =
        ctx.credential?.type === "oauth" ? ctx.credential.access : ctx.credential?.type === "api_key" ? ctx.credential.key : undefined;
      const auth = ctx.signal.aborted ? undefined : await resolveAccessToken({ apiKey: hinted });
      if (ctx.signal.aborted) return;
      const token = auth?.token ?? hinted;
      const kept = token ? catalogs.get(credentialKey(token)) : undefined;
      if (!ctx.allowNetwork || !auth) {
        if (kept?.models.length) {
          await ctx.publish({
            update: () => {
              offered = kept.models;
              offeredPaid = kept.paid;
            },
          });
        }
        return;
      }
      const key = credentialKey(auth.token);
      try {
        const override = showAllModels();
        const [raw, coverage, limits] = await Promise.all([
          usable(auth.token, ctx.force === true, ctx.signal),
          override ? Promise.resolve(undefined) : planCoverage(auth.token, ctx.signal),
          limitsForCatalogue(ctx.signal),
        ]);
        const known = catalogs.get(key)?.paid;
        const covered = coverage?.merged && coverage.ids ? planCovered(raw, coverage.ids) : [];
        const paid: Set<string> | undefined = covered.length
          ? new Set(covered.map((entry: { id: string }) => entry.id))
          : coverage?.merged
            ? known
            : undefined;
        const next = piModelConfigs(raw, limits).map((model: (typeof raw)[number]) => ({
          ...model,
          provider: CURSOR_PROVIDER_ID,
          baseUrl: AGENT,
        })) as CursorModel[];
        if (ctx.signal.aborted) return;
        catalogs.set(key, { models: next, paid });
        await ctx.publish({
          persist: { models: next, checkedAt: Date.now() },
          update: () => {
            offered = next;
            offeredPaid = paid;
          },
        });
      } catch (error) {
        const previous = catalogs.get(key);
        await ctx.publish({
          update: () => {
            offered = previous?.models ?? [];
            offeredPaid = previous?.paid;
          },
        });
        if (!(previous?.models.length ?? 0)) throw error;
      }
    },
    stream: (model, context, options) => streamCursor(model, context, options),
    streamSimple: (model, context, options) => streamCursor(model, context, options),
  };
}