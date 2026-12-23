import { Logger } from "../../../src/shared/logger.ts";
import { startRelay } from "./server.ts";

const log = new Logger(process.env.RELAY_LOG_FILE?.trim() || "./relay.log");

const secret = process.env.RELAY_SECRET ?? "";
const port = Number(process.env.RELAY_PORT ?? "8790");
const host = process.env.RELAY_BIND ?? "0.0.0.0";
const publicKeyPem = process.env.KICK_PUBLIC_KEY_PEM;
const publicKeyUrl = process.env.KICK_PUBLIC_KEY_URL;

// The bundle this file ships in is CommonJS, which has no top-level await, so
// startup runs inside main(). A failed start still waits for the log to flush
// before the process exits: exitCode lets the queued write finish first.
async function fail(message: string): Promise<void> {
  console.error(message);
  log.error(message);
  await log.flush();
  process.exitCode = 1;
}

async function main(): Promise<void> {
  if (secret.trim().length < 16) {
    await fail("Set RELAY_SECRET to a random string of at least 16 characters.");
    return;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    await fail("RELAY_PORT must be a port number.");
    return;
  }

  try {
    const relay = await startRelay({
      secret,
      port,
      host,
      publicKeyPem: publicKeyPem?.trim() ? publicKeyPem : undefined,
      publicKeyUrl: publicKeyUrl?.trim() || undefined,
      kofiToken: process.env.KOFI_VERIFICATION_TOKEN,
      fourthwallSecret: process.env.FOURTHWALL_WEBHOOK_SECRET,
      logger: log,
    });
    console.log(`relay listening on ${host}:${relay.port}`);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "relay failed to start";
    await fail(message);
  }
}

void main();
