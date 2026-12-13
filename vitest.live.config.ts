import { defineConfig } from "vitest/config";

/**
 * The live smoke tests talk to real services, so their filename stays
 * outside the default test include pattern and no env var in a normal
 * run can activate them. Run them on purpose with:
 *   STREAMCLERIC_LIVE=1 npx vitest run --config vitest.live.config.ts
 * Keep the shared options below in step with vitest.config.ts.
 */
export default defineConfig({
  test: {
    include: ["tests/live.smoke.ts"],
    environment: "node",
    testTimeout: 20_000,
    setupFiles: ["tests/setup-durable-writes.ts"],
  },
});
