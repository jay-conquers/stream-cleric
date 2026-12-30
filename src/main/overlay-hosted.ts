import { isIP } from "node:net";
import { brand, readBrandEnv, readBrandEnvFlag } from "../shared/brand";
import type { ChatMessage } from "../shared/types";
import type { Logger } from "./logger";
import { deriveOverlayTicketKey } from "./overlay-auth";
import { createTicketSigner, type TicketSigner } from "./overlay-tickets";
import { OverlayServer } from "./server";

/**
 * Hosted overlay configuration (Phase 3 design §2.3, §3, §5).
 *
 * The desktop derives its ticket key from the per-install root secret stored in
 * `overlay-auth.json`. A hosted tenant has no such file: provisioning supplies
 * its tenant id, its per-tenant signer key, its current claim epoch, its bind
 * address, and its public overlay hostname through the environment. This module
 * is the one place that reads and validates that contract, and the one place a
 * hosted signer is built.
 *
 * Fail-closed startup (design §2.3): once `STREAMCLERIC_HOSTED=1` is set, every
 * other hosted var is required and validated. Tenant material present without
 * that flag is itself an inconsistent combination, so it throws rather than
 * falling back to desktop mode. A missing or malformed value throws a plain
 * Error naming the offending variable; there is no partial config.
 */

/** The env suffix of each hosted var, relative to `brand.envPrefix`. */
const TENANT_ID = "TENANT_ID";
const SIGNER_KEY = "SIGNER_KEY";
const CLAIM_EPOCH = "CLAIM_EPOCH";
const OVERLAY_BIND = "OVERLAY_BIND";
const OVERLAY_HOSTNAME = "OVERLAY_HOSTNAME";

/** A 43-character unpadded base64url string (32 bytes). */
const SIGNER_KEY_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** A decimal non-negative integer with no leading zeros (except `0` itself). */
const CLAIM_EPOCH_SHAPE = /^(0|[1-9][0-9]*)$/;

/** A DNS hostname: lowercase labels, no scheme, no port, no trailing dot. */
const HOSTNAME_SHAPE =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** Whitespace anywhere in a tenant id disqualifies it. */
const TENANT_ID_WHITESPACE = /\s/;

/** The tenant id: 1-128 chars, no whitespace, no control characters. */
function isValidTenantId(value: string): boolean {
  if (value.length < 1 || value.length > 128 || TENANT_ID_WHITESPACE.test(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** The hosted overlay configuration a process runs with. */
export interface HostedOverlayConfig {
  readonly tenantId: string;
  /** A copy of the derived ticket-signing key (the `OverlayAuthStore.signingKey()` precedent). */
  signingKey(): Buffer;
  /** The current claim epoch. */
  claimEpoch(): number;
  /**
   * Set the current claim epoch. Monotonic: a value at or below the current
   * epoch is ignored (equal is a no-op). This is the seam a control plane's
   * epoch source plugs into in a later wave.
   */
  setClaimEpoch(n: number): void;
  /** The address the overlay server binds (the Fly-private interface posture). */
  readonly bind: string;
  /** The tenant's public overlay hostname. */
  readonly hostname: string;
}

/** The full env var name for a hosted suffix. */
function envName(suffix: string): string {
  return `${brand.envPrefix}_${suffix}`;
}

/**
 * Read and validate the hosted overlay contract.
 *
 * `null` means desktop mode: the flag is absent (or not exactly `1`) and none of
 * the five hosted vars is set. If the flag is absent but any tenant material is
 * present, the combination is inconsistent and throws (design §2.3). With the
 * flag set, any missing or malformed var throws.
 *
 * On success the signer-key env var is scrubbed from the real process env
 * (design §5); the derived key lives only in the returned config.
 */
export function loadHostedOverlayConfig(env: NodeJS.ProcessEnv = process.env): HostedOverlayConfig | null {
  if (!readBrandEnvFlag("HOSTED", env)) {
    for (const suffix of [TENANT_ID, SIGNER_KEY, CLAIM_EPOCH, OVERLAY_BIND, OVERLAY_HOSTNAME]) {
      if (readBrandEnv(suffix, env) !== undefined) {
        throw new Error(
          `${envName(suffix)} is set, but ${envName("HOSTED")}=1 is required when hosted material is set.`,
        );
      }
    }
    return null;
  }

  const tenantId = required(env, TENANT_ID);
  if (!isValidTenantId(tenantId)) {
    throw invalid(TENANT_ID, "must be 1–128 characters with no whitespace or control characters");
  }

  const signerKey = required(env, SIGNER_KEY);
  if (!SIGNER_KEY_SHAPE.test(signerKey) || Buffer.from(signerKey, "base64url").length !== 32) {
    throw invalid(SIGNER_KEY, "must be 43-character unpadded base64url encoding exactly 32 bytes");
  }

  const epochText = required(env, CLAIM_EPOCH);
  if (!CLAIM_EPOCH_SHAPE.test(epochText) || !Number.isSafeInteger(Number(epochText))) {
    throw invalid(CLAIM_EPOCH, "must be a decimal non-negative safe integer");
  }
  const epoch = Number(epochText);

  const bind = required(env, OVERLAY_BIND);
  if (bind !== "::" && isIP(bind) === 0) {
    throw invalid(OVERLAY_BIND, "must be an IPv4 or IPv6 literal, or ::");
  }

  const hostname = required(env, OVERLAY_HOSTNAME);
  if (!HOSTNAME_SHAPE.test(hostname)) {
    throw invalid(OVERLAY_HOSTNAME, "must be a lowercase DNS hostname with no scheme, port, or trailing dot");
  }

  const config = new HostedConfig(tenantId, deriveOverlayTicketKey(signerKey), epoch, bind, hostname);

  // Scrub the real process env even when a snapshot was passed in: the secret
  // must not outlive the load. On a process env this is the same object a
  // caller passed; on a snapshot it still removes the live process copy.
  delete process.env[envName(SIGNER_KEY)];

  return config;
}

/**
 * Build the hosted overlay server (Phase 3 F1). This is the one construction
 * site for the tenant-machine overlay listener: the hosted signer over the
 * tenant key, the claim verifier, the tenant-public hostname guard, the private
 * bind, and the strict port. Both the hosted Electron runtime and the
 * standalone overlay process call it, so the two cannot drift.
 */
export function createHostedOverlayServer(
  config: HostedOverlayConfig,
  recentMessages: () => ChatMessage[],
  log: Logger,
): OverlayServer {
  const signer = createHostedSigner(config);
  return new OverlayServer(recentMessages, log, {
    host: config.bind,
    guard: { mode: "hosted", publicHostname: config.hostname },
    // A hosted tenant must never drift to another port behind the gateway.
    strictPort: true,
    auth: {
      signer: () => signer,
      verifyClaimTicket: (token) => signer.verifyClaimTicket(token),
      hosted: true,
    },
  });
}

/** The single construction site for a hosted ticket signer. */
export function createHostedSigner(
  config: HostedOverlayConfig,
  options: { nowSeconds?: () => number } = {},
): TicketSigner {
  return createTicketSigner(config.signingKey(), {
    nowSeconds: options.nowSeconds,
    hosted: { tenantId: config.tenantId, epoch: () => config.claimEpoch() },
  });
}

class HostedConfig implements HostedOverlayConfig {
  readonly tenantId: string;
  readonly bind: string;
  readonly hostname: string;
  private readonly key: Buffer;
  private epoch: number;

  constructor(tenantId: string, key: Buffer, epoch: number, bind: string, hostname: string) {
    this.tenantId = tenantId;
    this.key = key;
    this.epoch = epoch;
    this.bind = bind;
    this.hostname = hostname;
  }

  signingKey(): Buffer {
    return Buffer.from(this.key);
  }

  claimEpoch(): number {
    return this.epoch;
  }

  setClaimEpoch(n: number): void {
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) return;
    if (n <= this.epoch) return;
    this.epoch = n;
  }
}

function required(env: NodeJS.ProcessEnv, suffix: string): string {
  const value = readBrandEnv(suffix, env);
  if (value === undefined) throw new Error(`${envName(suffix)} is required when hosted mode is enabled.`);
  return value;
}

function invalid(suffix: string, detail: string): Error {
  return new Error(`${envName(suffix)} ${detail}.`);
}
