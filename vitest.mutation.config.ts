import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "./vitest.config";

// Mutation runs instrument source files, which breaks tests that read source
// back from disk or pin exact generated output. Browser tests are also skipped:
// they are slow, flaky under parallel mutation workers, and not the target of
// this run. Every other suite behaves as in the normal vitest config.
export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      exclude: [
        ...configDefaults.exclude,
        "tests/widget-package.test.ts",
        "tests/overlay-pages.test.ts",
        "tests/browser-launch.test.ts",
        "tests/desk-layout.test.ts",
        "tests/desk-sub-align.test.ts",
        "tests/first-run-fit.test.ts",
        "tests/header-pills.test.ts",
        "tests/overlay-docs.test.ts",
        "tests/tts-card-style.test.ts",
        "tests/widget-registry.test.ts",
        "tests/widget-sandbox.test.ts",
      ],
    },
  }),
);
