import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { startRelay } from "../packages/relay/src/server";
import { LOG_OLD_FILES, Logger } from "../src/shared/logger";
import { expectPrivateMode } from "./expect-mode";

const SECRET = "relay-secret-for-tests";
const PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END PUBLIC KEY-----\n";

function tempLog(name: string): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cleric-relay-${name}-`));
  return { dir, file: path.join(dir, "relay.log") };
}

function kickHeaders(signature: string): Record<string, string> {
  return {
    "Kick-Event-Message-Id": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    "Kick-Event-Message-Timestamp": new Date().toISOString(),
    "Kick-Event-Type": "chat.message.sent",
    "Kick-Event-Version": "1",
    "Kick-Event-Signature": signature,
  };
}

function logText(file: string): string {
  return fs.readFileSync(file, "utf8");
}

function allLogText(dir: string): string {
  return fs
    .readdirSync(dir)
    .filter((name) => name.startsWith("relay.log"))
    .map((name) => fs.readFileSync(path.join(dir, name), "utf8"))
    .join("\n");
}

describe("relay persistent log", () => {
  it("writes a startup line to the file at RELAY_LOG_FILE", async () => {
    const { file } = tempLog("startup");
    const previous = process.env.RELAY_LOG_FILE;
    process.env.RELAY_LOG_FILE = file;
    try {
      const relay = await startRelay({
        secret: SECRET,
        publicKeyPem: PUBLIC_KEY,
        kofiToken: "kofi-token",
        fourthwallSecret: "fourthwall-token",
      });
      await relay.close();

      const text = logText(file);
      expect(text).toContain("relay starting");
      expect(text).toContain("relay listening on 127.0.0.1");
      expect(text).toContain('"relaySecret":true');
      expect(text).toContain('"kofiToken":true');
      expect(text).toContain('"fourthwallSecret":true');
      expectPrivateMode(file, 0o600);
    } finally {
      if (previous === undefined) delete process.env.RELAY_LOG_FILE;
      else process.env.RELAY_LOG_FILE = previous;
    }
  });

  it("leaves a failure line in the file for a bad-signature webhook", async () => {
    const { file } = tempLog("bad-signature");
    const relay = await startRelay({ secret: SECRET, publicKeyPem: PUBLIC_KEY, logFile: file });
    try {
      const response = await fetch(`http://127.0.0.1:${relay.port}/webhooks/kick`, {
        method: "POST",
        headers: kickHeaders(Buffer.alloc(64, 7).toString("base64")),
        body: "{}",
      });
      expect(response.status).toBe(401);
    } finally {
      await relay.close();
    }

    const text = logText(file);
    expect(text).toContain("kick webhook signature verification failed");
    expect(text).toContain('"platform":"kick"');
    expect(text).toContain('"reason":"signature mismatch"');
  });

  it("rotates at the shared Logger caps when injected a small maxBytes", async () => {
    const { file } = tempLog("rotation");
    const logger = new Logger(file, { maxBytes: 1 });
    const relay = await startRelay({ secret: SECRET, publicKeyPem: PUBLIC_KEY, logger });
    try {
      for (let index = 0; index < 7; index += 1) {
        const response = await fetch(`http://127.0.0.1:${relay.port}/webhooks/kick`, {
          method: "POST",
          headers: kickHeaders(Buffer.alloc(64, index + 1).toString("base64")),
          body: "{}",
        });
        expect(response.status).toBe(401);
      }
    } finally {
      await relay.close();
    }

    expect(LOG_OLD_FILES).toBe(5);
    for (let index = 1; index <= LOG_OLD_FILES; index += 1) {
      expect(fs.existsSync(`${file}.${index}`)).toBe(true);
    }
    expect(fs.existsSync(`${file}.${LOG_OLD_FILES + 1}`)).toBe(false);
    expect(logText(file)).toContain("relay stopped");
  });

  it("never writes a seeded secret value to the log file", async () => {
    const { dir, file } = tempLog("seeded-secret");
    const seededRelaySecret = "seeded-relay-secret-value-487-do-not-log";
    const seededKofiToken = "seeded-kofi-token-487-do-not-log";
    const seededFourthwallSecret = "seeded-fourthwall-secret-487-do-not-log";
    const relay = await startRelay({
      secret: seededRelaySecret,
      publicKeyPem: PUBLIC_KEY,
      kofiToken: seededKofiToken,
      fourthwallSecret: seededFourthwallSecret,
      logFile: file,
    });
    try {
      const response = await fetch(`http://127.0.0.1:${relay.port}/webhooks/kick`, {
        method: "POST",
        headers: kickHeaders(Buffer.alloc(64, 9).toString("base64")),
        body: "{}",
      });
      expect(response.status).toBe(401);
    } finally {
      await relay.close();
    }

    const text = allLogText(dir);
    expect(text).toContain("relay starting");
    expect(text).not.toContain(seededRelaySecret);
    expect(text).not.toContain(seededKofiToken);
    expect(text).not.toContain(seededFourthwallSecret);
  });
});
