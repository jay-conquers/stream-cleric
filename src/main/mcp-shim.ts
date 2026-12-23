import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The stdio shim's real path on this machine: the copy in the app's resources
 * when packaged, the checkout's scripts/ directory in development. It follows
 * the same resource-then-checkout order as the voice and whisper helpers, so a
 * GitHub-release install points at a file that exists in its resources.
 */
export function mcpShimScript(): string {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? "";
  if (resources) {
    const packaged = path.join(resources, "mcp-stdio.mjs");
    try {
      if (fs.existsSync(packaged)) return packaged;
    } catch {
      // The resources directory is unreadable. The checkout path is next.
    }
  }
  return path.resolve(here(), "../../scripts/mcp-stdio.mjs");
}

/** The main bundle's directory (dist/main) or this file's directory under vitest. */
function here(): string {
  if (typeof __dirname === "string") return __dirname;
  return path.dirname(fileURLToPath(import.meta.url));
}
