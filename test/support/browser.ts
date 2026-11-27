// Pulls lib.dom.d.ts into the root tsconfig's node-lib program (it has none) so client/src files that some
// test/*.test.ts files import for type checking (e.g. ../client/src/store.ts, pulled in via run-state.ts) compile;
// without this reference somewhere under test/**, `npm run typecheck`'s `-p tsconfig.json` step fails on
// window/location/KeyboardEvent/Crypto in client/src. Three retired drills carried this reference; this file is its
// new home.
/// <reference lib="dom" />
// Real-browser helper for the verify skill's journeys. playwright-core is a dev tool, not a dependency of the factory:
//   npm i --no-save playwright-core && npx playwright-core install chromium
// or point PLAYWRIGHT_CORE at an existing install's entry file (e.g. /tmp/pw/node_modules/playwright-core/index.mjs).
/* eslint-disable @typescript-eslint/no-explicit-any */
export async function launchBrowser(options: Record<string, unknown> = {}): Promise<any> {
  const entry = process.env.PLAYWRIGHT_CORE ?? "playwright-core";
  const playwright: any = await import(entry);
  return (playwright.chromium ?? playwright.default.chromium).launch(options);
}
