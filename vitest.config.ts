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
    globalSetup: ["tests/global-setup-temp-reaper.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      // Only the critical paths are gated. Thresholds are ratchet-only: each
      // value sits at (or a point under) the coverage measured when the gate
      // was set, so a change may raise them but a regression fails the run.
      // Measured 2026-12-13 on the full suite:
      //   app-updater.ts    lines 91.77  statements 82.77  functions 83.63  branches 75.75
      //   update-session.ts lines 93.33  statements 88.82  functions 95.83  branches 75.47
      //   secret-vault.ts   lines 87.96  statements 80.85  functions 95.23  branches 74.72
      //   server.ts         lines 86.75  statements 83.73  functions 91.83  branches 76.92
      include: [
        "src/main/app-updater.ts",
        "src/main/update-session.ts",
        "src/main/server.ts",
        "src/shared/secret-vault.ts",
      ],
      thresholds: {
        "**/src/main/app-updater.ts": { lines: 91, statements: 82, functions: 83, branches: 75 },
        "**/src/main/update-session.ts": { lines: 93, statements: 88, functions: 95, branches: 75 },
        "**/src/main/server.ts": { lines: 86, statements: 83, functions: 91, branches: 76 },
        "**/src/shared/secret-vault.ts": { lines: 87, statements: 80, functions: 95, branches: 74 },
      },
    },
  },
});
