import appPackage from "../../package.json";
import { brand, readBrandEnv } from "../shared/brand";
import { appLogPath, Logger } from "../shared/logger";
import { configDir } from "../shared/paths";
import { createHostedOverlayServer, loadHostedOverlayConfig } from "./overlay-hosted";
import { registerOverlaySurface } from "./overlay-surface";

/**
 * The tenant-machine overlay-only server (Phase 3 F1).
 *
 * This process exists only for a hosted tenant. It reads the same hosted env
 * contract the control plane delivers to the machine, serves the overlay route
 * surface on the shared brand overlay port, and exits loudly when it cannot.
 * Being spawned without hosted material is a configuration error — never a
 * silent success — because a tenant machine with no overlay listener is exactly
 * the F1 failure mode.
 */

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function main(): Promise<void> {
  // Resolve the data directory exactly as `cli.ts` does.
  const explicitDir = readBrandEnv("BOT_DIR");
  const dir = explicitDir || configDir();
  const log = new Logger(appLogPath(dir));
  const fatal = (err: unknown): void => {
    // The Logger redacts secrets; stderr stays generic. A tenant machine
    // silently missing its overlay is the F1 failure mode, so death is loud and
    // nonzero, but never at the cost of printing a credential.
    log.error("hosted overlay fatal error", { message: errorMessage(err) });
    console.error("The hosted overlay server stopped after an unexpected error.");
    void log.flush().finally(() => process.exit(1));
  };
  process.on("uncaughtException", fatal);
  process.on("unhandledRejection", fatal);

  let config;
  try {
    config = loadHostedOverlayConfig();
  } catch (err) {
    // The loader's messages name variables, never values. Surface the message
    // and exit nonzero: a malformed hosted contract must not half-start.
    log.error("hosted overlay configuration rejected", { message: errorMessage(err) });
    console.error(errorMessage(err));
    await log.flush();
    process.exit(1);
  }
  if (!config) {
    const message = "Hosted mode is not configured. The overlay server runs only for hosted tenants.";
    log.error("hosted overlay refused to start: hosted mode is not configured");
    console.error(message);
    await log.flush();
    process.exit(1);
  }

  const server = createHostedOverlayServer(config, () => [], log);
  const surface = registerOverlaySurface(server, { dir, log, version: appPackage.version });

  try {
    // The shared brand port the gateway's snapshot matches. `strictPort` comes
    // from the hosted construction: a busy port is a loud failure, never a
    // silent drift to another port.
    await server.start(brand.overlayPort);
  } catch (err) {
    log.error("hosted overlay failed to start", { message: errorMessage(err) });
    console.error(`The hosted overlay server could not start: ${errorMessage(err)}`);
    await log.flush();
    process.exit(1);
  }

  log.info("hosted overlay listening", { port: server.port, epoch: config.claimEpoch() });

  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    void server.stop().then(
      async () => {
        surface.close();
        log.info("hosted overlay stopped");
        await log.flush();
        process.exit(0);
      },
      async (err: unknown) => {
        surface.close();
        log.error("hosted overlay stop failed", { message: errorMessage(err) });
        await log.flush();
        process.exit(0);
      },
    );
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

void main();
