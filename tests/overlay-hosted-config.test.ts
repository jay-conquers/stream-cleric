import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deriveOverlayTicketKey } from "../src/main/overlay-auth";
import { createHostedSigner, loadHostedOverlayConfig } from "../src/main/overlay-hosted";

const PREFIX = "STREAMCLERIC_";
const SUFFIXES = ["HOSTED", "TENANT_ID", "SIGNER_KEY", "CLAIM_EPOCH", "OVERLAY_BIND", "OVERLAY_HOSTNAME"] as const;

/** 32 bytes rendered as the canonical 43-character unpadded base64url form. */
const SIGNER_SECRET = Buffer.from("0123456789abcdef0123456789abcdef", "utf8").toString("base64url");

const saved = new Map<string, string | undefined>();

beforeEach(() => {
  for (const suffix of SUFFIXES) {
    const name = `${PREFIX}${suffix}`;
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
});

afterEach(() => {
  for (const suffix of SUFFIXES) {
    const name = `${PREFIX}${suffix}`;
    const before = saved.get(name);
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
  saved.clear();
});

/** Set the whole contract, with per-var overrides for the malformed cases. */
function setEnv(over: Partial<Record<(typeof SUFFIXES)[number], string | undefined>> = {}): void {
  const values: Record<(typeof SUFFIXES)[number], string | undefined> = {
    HOSTED: "1",
    TENANT_ID: "tenant-alpha",
    SIGNER_KEY: SIGNER_SECRET,
    CLAIM_EPOCH: "4",
    OVERLAY_BIND: "0.0.0.0",
    OVERLAY_HOSTNAME: "tenant-alpha.overlay.cantriplabs.com",
    ...over,
  };
  for (const suffix of SUFFIXES) {
    const value = values[suffix];
    if (value === undefined) delete process.env[`${PREFIX}${suffix}`];
    else process.env[`${PREFIX}${suffix}`] = value;
  }
}

describe("W3.1 hosted config loader", () => {
  it("returns null when the flag is absent and no hosted material is present", () => {
    expect(loadHostedOverlayConfig()).toBeNull();
  });

  it("throws naming each hosted var when the flag is absent but that material is present", () => {
    for (const suffix of ["TENANT_ID", "SIGNER_KEY", "CLAIM_EPOCH", "OVERLAY_BIND", "OVERLAY_HOSTNAME"] as const) {
      setEnv({
        HOSTED: undefined,
        TENANT_ID: undefined,
        SIGNER_KEY: undefined,
        CLAIM_EPOCH: undefined,
        OVERLAY_BIND: undefined,
        OVERLAY_HOSTNAME: undefined,
      });
      process.env[`${PREFIX}${suffix}`] = "some-value";
      expect(() => loadHostedOverlayConfig(), suffix).toThrow(new RegExp(`${PREFIX}${suffix}`));
    }
  });

  it("throws when the flag is not exactly 1 and full hosted material is present", () => {
    setEnv({ HOSTED: "true" });
    expect(() => loadHostedOverlayConfig()).toThrow(new RegExp(`${PREFIX}HOSTED=1`));
  });

  it("returns null when the flag is not exactly 1 and no hosted material is present", () => {
    setEnv({ HOSTED: "true", TENANT_ID: undefined, SIGNER_KEY: undefined, CLAIM_EPOCH: undefined, OVERLAY_BIND: undefined, OVERLAY_HOSTNAME: undefined });
    expect(loadHostedOverlayConfig()).toBeNull();
  });

  const malformed: Array<{ suffix: (typeof SUFFIXES)[number]; value: string }> = [
    { suffix: "TENANT_ID", value: "has whitespace" },
    { suffix: "TENANT_ID", value: "x".repeat(129) },
    { suffix: "TENANT_ID", value: "control\tchar" },
    { suffix: "SIGNER_KEY", value: "short" },
    { suffix: "SIGNER_KEY", value: Buffer.from("only-16-bytes!!!!").toString("base64url") },
    { suffix: "CLAIM_EPOCH", value: "01" },
    { suffix: "CLAIM_EPOCH", value: "-1" },
    { suffix: "CLAIM_EPOCH", value: "abc" },
    { suffix: "CLAIM_EPOCH", value: "9007199254740992" },
    // W3.5/F14: the bind must be an IP literal, not any non-empty string.
    { suffix: "OVERLAY_BIND", value: "localhost" },
    { suffix: "OVERLAY_BIND", value: "tenant.example.com" },
    { suffix: "OVERLAY_BIND", value: "127.0.0.1:4777" },
    { suffix: "OVERLAY_BIND", value: "0.0.0.0 " },
    { suffix: "OVERLAY_BIND", value: "fd00::1/64" },
    { suffix: "OVERLAY_HOSTNAME", value: "https://tenant.example.com" },
    { suffix: "OVERLAY_HOSTNAME", value: "Tenant.Example.com" },
    { suffix: "OVERLAY_HOSTNAME", value: "tenant.example.com:443" },
    { suffix: "OVERLAY_HOSTNAME", value: "tenant.example.com." },
  ];

  it("throws naming the offending var when any required piece is missing", () => {
    for (const suffix of ["TENANT_ID", "SIGNER_KEY", "CLAIM_EPOCH", "OVERLAY_BIND", "OVERLAY_HOSTNAME"] as const) {
      setEnv({ [suffix]: undefined });
      expect(() => loadHostedOverlayConfig(), suffix).toThrow(new RegExp(`${PREFIX}${suffix}`));
    }
  });

  it("throws naming the offending var when any piece is malformed", () => {
    for (const row of malformed) {
      setEnv({ [row.suffix]: row.value });
      expect(() => loadHostedOverlayConfig(), `${row.suffix}=${row.value}`).toThrow(new RegExp(`${PREFIX}${row.suffix}`));
    }
  });

  it("accepts an IPv4 or IPv6 bind literal, including ::", () => {
    for (const bind of ["0.0.0.0", "127.0.0.1", "::", "::1", "fd00::1"]) {
      setEnv({ OVERLAY_BIND: bind });
      expect(loadHostedOverlayConfig()?.bind, bind).toBe(bind);
    }
  });

  it("loads a valid env, derives the key, and keeps the epoch monotonic", () => {
    setEnv();
    const config = loadHostedOverlayConfig();
    expect(config).not.toBeNull();
    expect(config?.tenantId).toBe("tenant-alpha");
    expect(config?.bind).toBe("0.0.0.0");
    expect(config?.hostname).toBe("tenant-alpha.overlay.cantriplabs.com");
    expect(config?.claimEpoch()).toBe(4);
    expect(config?.signingKey().equals(deriveOverlayTicketKey(SIGNER_SECRET))).toBe(true);

    config?.setClaimEpoch(5);
    expect(config?.claimEpoch()).toBe(5);
    config?.setClaimEpoch(5);
    expect(config?.claimEpoch()).toBe(5);
    config?.setClaimEpoch(4);
    expect(config?.claimEpoch()).toBe(5);
    config?.setClaimEpoch(6);
    expect(config?.claimEpoch()).toBe(6);
    config?.setClaimEpoch(-1);
    expect(config?.claimEpoch()).toBe(6);
  });

  it("scrubs the signer key from the real process env, and the loaded signer still works", () => {
    setEnv();
    const config = loadHostedOverlayConfig();
    expect(config).not.toBeNull();
    expect(process.env.STREAMCLERIC_SIGNER_KEY).toBeUndefined();
    const signer = createHostedSigner(config!);
    const token = signer.mintSocketTicket("chat");
    expect(signer.verify(token)?.tnt).toBe("tenant-alpha");
  });

  it("scrubs the real env but leaves a passed-in snapshot untouched", () => {
    setEnv();
    const snapshot = { ...process.env };
    const config = loadHostedOverlayConfig(snapshot);
    expect(config).not.toBeNull();
    expect(process.env.STREAMCLERIC_SIGNER_KEY).toBeUndefined();
    expect(snapshot.STREAMCLERIC_SIGNER_KEY).toBe(SIGNER_SECRET);
  });
});
