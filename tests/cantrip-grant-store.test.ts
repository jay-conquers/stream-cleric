import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { CantripGrantStore, type CantripGrant } from "../src/main/cantrip/grant-store";
import { flushDurableWrites } from "../src/shared/durable-write";
import { installSecretCipher, isSecretEnvelope, type SecretCipher } from "../src/shared/secret-vault";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";

const GRANT: CantripGrant = {
  refreshToken: "refresh-TESTTOKEN",
  grantId: "grant-1",
  installName: "Studio PC",
  scopes: ["jobs:submit", "pool:sync"],
  linkedAt: "2026-12-30T12:00:00.000Z",
};

describe("cantrip grant store", () => {
  it("round-trips a grant through the sealed vault", async () => {
    const dir = tempDir("cleric-cantrip-grant-");
    installSecretCipher(testCipher(key("a")));
    const store = new CantripGrantStore(dir);
    await store.save(GRANT);
    await flushDurableWrites();
    const disk = fs.readFileSync(store.file, "utf8");
    expect(disk).not.toContain(GRANT.refreshToken);
    expect(isSecretEnvelope(JSON.parse(disk))).toBe(true);
    expectPrivateMode(store.file, 0o600);

    const reopened = new CantripGrantStore(dir);
    expect(reopened.load()).toEqual(GRANT);
    expect(reopened.notice()).toBe("");
  });

  it("clears the grant file", async () => {
    const dir = tempDir("cleric-cantrip-grant-");
    const store = new CantripGrantStore(dir);
    await store.save(GRANT);
    await flushDurableWrites();
    expect(fs.existsSync(store.file)).toBe(true);
    store.clear();
    expect(fs.existsSync(store.file)).toBe(false);
  });

  it("surfaces the vault refusal and never replaces a sealed file it cannot open", async () => {
    const dir = tempDir("cleric-cantrip-grant-");
    installSecretCipher(testCipher(key("a")));
    await new CantripGrantStore(dir).save(GRANT);
    await flushDurableWrites();
    const sealed = fs.readFileSync(new CantripGrantStore(dir).file, "utf8");

    installSecretCipher(testCipher(key("b")));
    const locked = new CantripGrantStore(dir);
    expect(locked.load()).toBeNull();
    expect(locked.notice()).toContain("protected by the system key store");
    expect(() => locked.save({ ...GRANT, installName: "Other PC" })).toThrow(/protected by the system key store/);
    expect(fs.readFileSync(locked.file, "utf8")).toBe(sealed);
  });

  it("surfaces the refusal when no OS key store is installed", async () => {
    const dir = tempDir("cleric-cantrip-grant-");
    installSecretCipher(testCipher(key("a")));
    await new CantripGrantStore(dir).save(GRANT);
    await flushDurableWrites();

    installSecretCipher(null);
    const locked = new CantripGrantStore(dir);
    expect(locked.load()).toBeNull();
    expect(locked.notice()).toContain("protected by the system key store");
    expect(() => locked.save(GRANT)).toThrow(/protected by the system key store/);
  });
});

function key(name: string): Buffer {
  return createHash("sha256").update(`secret-vault-test-${name}`).digest();
}

function testCipher(secretKey: Buffer): SecretCipher {
  return {
    available: () => true,
    encrypt(plain: string): Uint8Array {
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
