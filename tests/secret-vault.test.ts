import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BotStore } from "../packages/bot/src/store";
import { McpStore } from "../src/main/mcp-store";
import { SettingsStore } from "../src/main/settings";
import { TokenStore } from "../src/main/tokens";
import { flushDurableWrites } from "../src/shared/durable-write";
import { readJson, writePrivateJson } from "../src/shared/private-file";
import {
  installSecretCipher,
  isSecretEnvelope,
  migrateSecretDirectory,
  osKeyStoreAvailable,
  sealedUploadMessage,
  type SecretCipher,
} from "../src/shared/secret-vault";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";

const TOKEN = "access-TESTTOKEN";
const REFRESH = "refresh-TESTTOKEN";
const SECOND = "second-token-value";

const deskTokens = {
  clientId: "client1234567890",
  accessToken: TOKEN,
  refreshToken: REFRESH,
  expiresAt: 1_900_000_000_000,
  scopes: ["chat:read"],
  userId: "42",
  login: "examplechannel",
};

describe("OS key store selection", () => {
  it("uses the OS store on macOS, Windows, and a Linux keyring", () => {
    expect(osKeyStoreAvailable({ encryptionAvailable: true, platform: "darwin", linuxBackend: null })).toBe(true);
    expect(osKeyStoreAvailable({ encryptionAvailable: true, platform: "win32", linuxBackend: null })).toBe(true);
    expect(osKeyStoreAvailable({ encryptionAvailable: true, platform: "linux", linuxBackend: "gnome_libsecret" })).toBe(true);
    expect(osKeyStoreAvailable({ encryptionAvailable: true, platform: "linux", linuxBackend: "kwallet6" })).toBe(true);
  });

  it("keeps private files when Linux has no keyring", () => {
    expect(osKeyStoreAvailable({ encryptionAvailable: true, platform: "linux", linuxBackend: "basic_text" })).toBe(false);
    expect(osKeyStoreAvailable({ encryptionAvailable: true, platform: "linux", linuxBackend: "unknown" })).toBe(false);
    expect(osKeyStoreAvailable({ encryptionAvailable: false, platform: "linux", linuxBackend: "gnome_libsecret" })).toBe(false);
    expect(osKeyStoreAvailable({ encryptionAvailable: false, platform: "darwin", linuxBackend: null })).toBe(false);
  });
});

describe("secret file encryption", () => {
  it("seals a saved login and reads it back", async () => {
    const dir = tempDir("cleric-vault-");
    installSecretCipher(testCipher(key("a")));
    const tokens = new TokenStore(dir);
    await tokens.save(deskTokens);
    await flushDurableWrites();
    const disk = fs.readFileSync(tokens.file, "utf8");
    expect(disk).not.toContain(TOKEN);
    expect(disk).not.toContain(REFRESH);
    expect(isSecretEnvelope(JSON.parse(disk))).toBe(true);
    expectPrivateMode(tokens.file, 0o600);
    expect(new TokenStore(dir).current).toEqual(deskTokens);
    new TokenStore(dir).clear();
    expect(fs.existsSync(tokens.file)).toBe(false);
  });

  it("seals bot secrets and keeps the same keys on the next load", async () => {
    const dir = tempDir("cleric-vault-bot-");
    installSecretCipher(testCipher(key("a")));
    const first = new BotStore(dir).loadSecrets();
    await flushDurableWrites();
    const disk = fs.readFileSync(path.join(dir, "bot-secrets.json"), "utf8");
    expect(disk).not.toContain(first.apiKey);
    expect(disk).not.toContain(first.sessionSecret);
    expect(new BotStore(dir).loadSecrets()).toEqual(first);
    expectPrivateMode(path.join(dir, "bot-secrets.json"), 0o600);
  });

  it("leaves settings, chat-hook secrets, and assistant digests unsealed", async () => {
    const dir = tempDir("cleric-vault-plain-");
    installSecretCipher(testCipher(key("a")));
    const settings = new SettingsStore(dir);
    await settings.update({ twitchChannel: "examplechannel" });
    const settingsDisk = fs.readFileSync(settings.file, "utf8");
    expect(settingsDisk).toContain("examplechannel");
    expect(settingsDisk).not.toContain("streamClericSecret");

    const store = new BotStore(dir);
    const config = store.loadConfig();
    config.hooks.push({
      id: "reader",
      name: "reader",
      enabled: false,
      trigger: "ask",
      keywords: [],
      url: "https://hooks.example/in",
      method: "POST",
      secret: "hook-secret-value",
      timeoutMs: 5000,
      cooldownSec: 5,
      userCooldownSec: 15,
      level: "everyone",
      reply: "none",
      allowBroadcaster: false,
      platforms: "all",
    });
    await store.saveConfig(config);
    const botDisk = fs.readFileSync(store.configFile, "utf8");
    expect(botDisk).toContain("hook-secret-value");
    expect(botDisk).not.toContain("streamClericSecret");

    const created = await new McpStore(dir).create("desk");
    await flushDurableWrites();
    const mcpDisk = fs.readFileSync(path.join(dir, "mcp.json"), "utf8");
    expect(mcpDisk).not.toContain(created.secret);
    expect(mcpDisk).not.toContain("streamClericSecret");
    expect(mcpDisk).toContain("digest");
  });

  it("writes private JSON when secure storage is unavailable", async () => {
    const dir = tempDir("cleric-vault-off-");
    let encrypted = 0;
    installSecretCipher({
      available: () => false,
      encrypt: () => {
        encrypted += 1;
        throw new Error("keyring refused");
      },
      decrypt: () => {
        throw new Error("keyring refused");
      },
    });
    const tokens = new TokenStore(dir);
    await tokens.save(deskTokens);
    await flushDurableWrites();
    const disk = fs.readFileSync(tokens.file, "utf8");
    expect(encrypted).toBe(0);
    expect(JSON.parse(disk).accessToken).toBe(TOKEN);
    expectPrivateMode(tokens.file, 0o600);
    expect(new TokenStore(dir).current?.login).toBe("examplechannel");
    const moved = await migrateSecretDirectory(dir);
    expect(moved.mode).toBe("plain");
    expect(fs.readFileSync(tokens.file, "utf8")).toContain(TOKEN);
  });
});

describe("secret migration", () => {
  it("replaces a plain login with a sealed copy that still signs the user in", async () => {
    const dir = tempDir("cleric-vault-move-");
    const file = path.join(dir, "tokens.json");
    fs.writeFileSync(file, `${JSON.stringify(deskTokens)}\n`);
    fs.writeFileSync(path.join(dir, "settings.json"), `${JSON.stringify({ twitchChannel: "examplechannel" })}\n`);
    installSecretCipher(testCipher(key("a")));
    const moved = await migrateSecretDirectory(dir);
    expect(moved.mode).toBe("safeStorage");
    expect(moved.sealed).toEqual(["tokens.json"]);
    expect(moved.failed).toEqual([]);
    const disk = fs.readFileSync(file, "utf8");
    expect(disk).not.toContain(TOKEN);
    expect(disk).not.toContain(REFRESH);
    expectPrivateMode(file, 0o600);
    expect(new TokenStore(dir).current).toEqual(deskTokens);
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).toContain("examplechannel");
  });

  it("leaves the plain file in place when sealing fails", async () => {
    const dir = tempDir("cleric-vault-fail-");
    const file = path.join(dir, "tokens.json");
    const body = `${JSON.stringify(deskTokens)}\n`;
    fs.writeFileSync(file, body);
    installSecretCipher({
      available: () => true,
      encrypt: () => {
        throw new Error("keyring refused");
      },
      decrypt: () => {
        throw new Error("keyring refused");
      },
    });
    const moved = await migrateSecretDirectory(dir);
    expect(moved.failed).toEqual(["tokens.json"]);
    expect(fs.readFileSync(file, "utf8")).toBe(body);
    expect(new TokenStore(dir).current).toEqual(deskTokens);
  });

  it("seals the files it can and leaves the one that failed as plain text", async () => {
    const dir = tempDir("cleric-vault-part-");
    fs.writeFileSync(path.join(dir, "tokens.json"), `${JSON.stringify(deskTokens)}\n`);
    fs.writeFileSync(path.join(dir, "bot-tokens.json"), `${JSON.stringify({ ...deskTokens, refreshToken: SECOND })}\n`);
    installSecretCipher(testCipher(key("a"), (plain) => plain.includes(SECOND)));
    const moved = await migrateSecretDirectory(dir);
    expect(moved.sealed).toEqual(["tokens.json"]);
    expect(moved.failed).toEqual(["bot-tokens.json"]);
    expect(fs.readFileSync(path.join(dir, "tokens.json"), "utf8")).not.toContain(TOKEN);
    expect(fs.readFileSync(path.join(dir, "bot-tokens.json"), "utf8")).toContain(SECOND);
    expect(new TokenStore(dir).current).toEqual(deskTokens);
    expect(new BotStore(dir).loadTokens()?.refreshToken).toBe(SECOND);
  });

  it("does not rewrite a file that is already sealed or not JSON", async () => {
    const dir = tempDir("cleric-vault-skip-");
    installSecretCipher(testCipher(key("a")));
    await writePrivateJson(path.join(dir, "kick-relay.json"), { secret: "relay-secret-value" });
    await flushDurableWrites();
    const sealed = fs.readFileSync(path.join(dir, "kick-relay.json"));
    fs.writeFileSync(path.join(dir, "ask-keys.json"), "{ not json");
    const moved = await migrateSecretDirectory(dir);
    expect(moved.unchanged).toEqual(["kick-relay.json", "ask-keys.json"]);
    expect(fs.readFileSync(path.join(dir, "kick-relay.json")).equals(sealed)).toBe(true);
    expect(fs.readFileSync(path.join(dir, "ask-keys.json"), "utf8")).toBe("{ not json");
    expect(readJson(path.join(dir, "kick-relay.json"))).toEqual({ secret: "relay-secret-value" });
  });

  it("does not replace a sealed file the key store can no longer open", async () => {
    const dir = tempDir("cleric-vault-lock-");
    installSecretCipher(testCipher(key("a")));
    const tokens = new TokenStore(dir);
    await tokens.save(deskTokens);
    await flushDurableWrites();
    const sealed = fs.readFileSync(tokens.file);
    installSecretCipher(testCipher(key("b")));
    const locked = new TokenStore(dir);
    expect(locked.current).toBeNull();
    expect(() => locked.save({ ...deskTokens, accessToken: "access-OTHER" })).toThrow(/left unchanged/);
    expect(fs.readFileSync(tokens.file).equals(sealed)).toBe(true);
    installSecretCipher(testCipher(key("a")));
    expect(new TokenStore(dir).current).toEqual(deskTokens);
  });

  it("does not let a headless process replace a sealed file with a new secret", async () => {
    const dir = tempDir("cleric-vault-docker-");
    installSecretCipher(testCipher(key("a")));
    const store = new BotStore(dir);
    const secrets = store.loadSecrets();
    await flushDurableWrites();
    const sealed = fs.readFileSync(store.secretFile);
    installSecretCipher(null);
    const headless = new BotStore(dir);
    headless.loadSecrets();
    await flushDurableWrites();
    expect(fs.readFileSync(store.secretFile).equals(sealed)).toBe(true);
    expect(() => headless.saveSecrets({ ...secrets, seJwt: "jwt-TEST" })).toThrow(/left unchanged/);
    expect(fs.readFileSync(store.secretFile).equals(sealed)).toBe(true);
    installSecretCipher(testCipher(key("a")));
    expect(new BotStore(dir).loadSecrets()).toEqual(secrets);
  });
});

describe("sealed upload", () => {
  it("names the file and does not include the sealed body", () => {
    const message = sealedUploadMessage("bot-tokens.json");
    expect(message).toContain("bot-tokens.json");
    expect(message).not.toContain("sealed-body");
    expect(isSecretEnvelope({ streamClericSecret: 1, scheme: "safeStorage", data: "sealed-body" })).toBe(true);
    expect(message).not.toContain("streamClericSecret");
  });
});

function key(name: string): Buffer {
  return createHash("sha256").update(`secret-vault-test-${name}`).digest();
}

function testCipher(secretKey: Buffer, fail?: (plain: string) => boolean): SecretCipher {
  return {
    available: () => true,
    encrypt(plain: string): Uint8Array {
      if (fail?.(plain)) throw new Error("keyring refused");
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secretKey, iv);
      const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), enc]);
    },
    decrypt(blob: Uint8Array): string {
      const buf = Buffer.from(blob);
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const enc = buf.subarray(28);
      const decipher = createDecipheriv("aes-256-gcm", secretKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
    },
  };
}
