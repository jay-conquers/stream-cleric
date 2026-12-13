import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // tests/live.smoke.ts stays outside this include on purpose: the live
    // smoke tests talk to real services and run only through
    // vitest.live.config.ts, never because an env var was set.
    environment: "node",
    testTimeout: 20_000,
    setupFiles: ["tests/setup-durable-writes.ts"],
  },
});
