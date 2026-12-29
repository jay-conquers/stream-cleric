import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build as viteBuild } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
// Icons are not rendered here: electron-builder's beforePack hook
// (scripts/generate-icons.cjs) is the single place that renders them.

const tsc = path.join(root, "..", "node_modules", "typescript", "bin", "tsc");
const typecheck = spawnSync(process.execPath, [tsc, "--noEmit"], { stdio: "inherit" });
if (typecheck.status !== 0) process.exit(typecheck.status ?? 1);

const packageTypecheck = spawnSync(process.execPath, [tsc, "--noEmit", "-p", "tsconfig.packages.json"], { stdio: "inherit" });
if (packageTypecheck.status !== 0) process.exit(packageTypecheck.status ?? 1);

const shared = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  external: ["electron", "esbuild"],
  sourcemap: true,
  legalComments: "none",
};

await build({
  ...shared,
  entryPoints: ["src/main/index.ts"],
  outfile: "dist/main/index.cjs",
});

const overlayWriter = path.resolve("dist/overlay/write-templates.mjs");
await build({
  entryPoints: ["src/main/overlay-script.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: overlayWriter,
  external: ["esbuild"],
  logLevel: "silent",
});
const { writeOverlayTemplates } = await import(pathToFileURL(overlayWriter).href);
writeOverlayTemplates(path.resolve("dist/overlay"));
rmSync(overlayWriter);

await build({
  ...shared,
  entryPoints: ["src/preload/index.ts"],
  outfile: "dist/preload/index.cjs",
});

// The styled thumbnail overlay page (#913). The main process reads this in a
// packaged app; dev builds the same entry from source at runtime.
await build({
  entryPoints: ["src/overlay/thumbnail-page.ts"],
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "iife",
  minify: false,
  treeShaking: false,
  legalComments: "none",
  outfile: "dist/overlay/thumbnail-page.js",
});

await viteBuild({ configFile: "vite.config.ts" });
