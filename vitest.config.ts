import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "client/src/**/*.test.ts"],
    setupFiles: ["test/support/clean-env.mjs", "test/support/no-network.mjs"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Console output (the expected [models]/[settings]/[harness] rejections) is replayed only for failing tests.
    silent: "passed-only",
    // Suppresses ALL ExperimentalWarning in test workers, not only node:sqlite's (the one emitted today). The warning has no code, so its category is the narrowest switch.
    execArgv: ["--disable-warning=ExperimentalWarning"],
  },
});
