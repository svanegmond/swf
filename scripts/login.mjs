#!/usr/bin/env node
// Host-side subscription login for the SWF service identity. Run as the user the service runs as.
//   node scripts/login.mjs              device-code login for Codex (default)
//   node scripts/login.mjs cursor       browser PKCE login for Cursor models
//   node scripts/login.mjs --status     non-secret status for the default provider (codex)
//   node scripts/login.mjs cursor --status
//   node scripts/login.mjs --logout     remove the stored Codex credential
//   node scripts/login.mjs cursor --logout
// The file is Pi's auth.json (SWF_CREDENTIALS_FILE or $PI_CODING_AGENT_DIR override); SWF touches only the named provider entry.
import { createInterface } from "node:readline/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { buildCursorProvider, CURSOR_PROVIDER_ID } from "../server/cursor-provider.ts";
import { FileCredentialStore, resolveCredentialsPath } from "../server/credential-store.ts";
import { ANTHROPIC_PROVIDER_ID, CODEX_PROVIDER_ID } from "../server/models.ts";
import { makePaths } from "../server/paths.ts";

const PROVIDERS = {
  [CODEX_PROVIDER_ID]: { label: "Codex", mount: (models) => models.setProvider(openaiCodexProvider()) },
  [CURSOR_PROVIDER_ID]: { label: "Cursor", mount: (models) => models.setProvider(buildCursorProvider()) },
  [ANTHROPIC_PROVIDER_ID]: { label: "Anthropic", mount: (models) => models.setProvider(anthropicProvider()) },
};

function parseArgs(argv) {
  const rest = [...argv];
  let provider = CODEX_PROVIDER_ID;
  if (rest[0] && !rest[0].startsWith("--") && Object.hasOwn(PROVIDERS, rest[0])) {
    provider = rest.shift();
  }
  const mode = rest[0];
  return { provider, mode };
}

const { provider: PROVIDER, mode } = parseArgs(process.argv.slice(2));
if (!Object.hasOwn(PROVIDERS, PROVIDER)) {
  console.error(`unknown provider ${PROVIDER}; use one of: ${Object.keys(PROVIDERS).join(", ")}`);
  process.exit(2);
}

const file = resolveCredentialsPath(process.env, makePaths().workspace);
if (!file) {
  console.error("Set SWF_CREDENTIALS_FILE to a path outside SWF_ROOT before logging in.");
  process.exit(1);
}
const credentials = new FileCredentialStore(file);
const models = createModels({ credentials });
PROVIDERS[PROVIDER].mount(models);

if (mode === "--logout") {
  await models.logout(PROVIDER);
  console.log(`removed ${PROVIDER} from ${file}`);
} else if (mode === "--status") {
  const stored = await credentials.read(PROVIDER);
  if (stored?.type !== "oauth") {
    console.log(`${PROVIDER}: not logged in (${file}). Run: npm run login${PROVIDER === CODEX_PROVIDER_ID ? "" : ` -- ${PROVIDER}`}`);
    process.exit(1);
  }
  try {
    const auth = await models.getAuth(PROVIDER);
    if (!auth) throw new Error("provider resolved no auth");
    const after = await credentials.read(PROVIDER);
    console.log(`${PROVIDER}: ok, access token expires ${new Date(after.expires).toISOString()} (${file})`);
  } catch (error) {
    console.log(`${PROVIDER}: stored login does not work (${error instanceof Error ? error.message : String(error)}). Run: npm run login${PROVIDER === CODEX_PROVIDER_ID ? "" : ` -- ${PROVIDER}`}`);
    process.exit(1);
  }
} else if (mode === undefined) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await models.login(
      PROVIDER,
      "oauth",
      {
        async prompt(prompt) {
          if (prompt.type === "select") {
            const device = prompt.options.find((option) => option.id === "device_code");
            if (device) return device.id;
            return (await rl.question(`${prompt.message} (${prompt.options.map((o) => o.id).join("/")}): `)).trim();
          }
          return (await rl.question(`${prompt.message}: `)).trim();
        },
        notify(event) {
          if (event.type === "device_code") console.log(`Open ${event.verificationUri} and enter code ${event.userCode}`);
          else if (event.type === "auth_url") console.log(`Open ${event.url}${event.instructions ? `\n${event.instructions}` : ""}`);
          else if (event.type === "info" || event.type === "progress") console.log(event.message);
        },
      },
      { agentName: "swf" },
    );
    console.log(`stored ${PROVIDER} (${PROVIDERS[PROVIDER].label}) login in ${file}`);
  } catch (error) {
    console.error(`login failed${error?.code ? ` (${error.code})` : ""}; no credential stored`);
    process.exitCode = 1;
  } finally {
    rl.close();
  }
} else {
  console.error("usage: node scripts/login.mjs [cursor] [--status|--logout]");
  process.exit(2);
}