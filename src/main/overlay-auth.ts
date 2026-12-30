import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { ensurePrivateDir, readJson, tightenFile, writePrivateJson } from "../shared/private-file";
import { createTicketSigner, type TicketSigner } from "./overlay-tickets";

/**
 * The overlay trust root (design §2): one per-install root secret in the app
 * data dir, following `McpStore`'s private-file patterns. It is separate from
 * the MCP install secret on purpose — rotating the overlay key must not churn
 * the media/source ids that secret derives, and vice versa.
 *
 * The secret is stored recoverable (not digest-only) so the desk can re-display
 * the overlay URL at any time. Its only persistent home is `overlay-auth.json`;
 * it is never logged and never enters a public state object.
 */

/** The context the signing key is derived under (design §3). */
const KEY_CONTEXT = "stream-cleric/overlay-ticket-key/v1";

/** The minimal log surface the store needs. A Logger satisfies it. */
export interface OverlayAuthLog {
  warn(message: string, extra?: Record<string, unknown>): void;
}

/** A warning sink that drops everything, for callers without a logger. */
const silentLog: OverlayAuthLog = { warn: () => undefined };

export class OverlayAuthStore {
  readonly file: string;
  private secret: string;
  private key: Buffer;
  private currentSigner: TicketSigner;
  private readonly log: OverlayAuthLog;
  /**
   * The serialized write queue. Each unit is chained with `then(run, run)` so a
   * rejected unit settles only its own caller while the queue keeps running.
   */
  private writing: Promise<void> = Promise.resolve();
  /** True once the current root secret is known to be on disk. */
  private persisted = false;

  constructor(dir: string, log: OverlayAuthLog = silentLog) {
    ensurePrivateDir(dir);
    this.file = path.join(dir, "overlay-auth.json");
    this.log = log;
    const loaded = readSecret(readJson(this.file));
    const generated = loaded === null;
    // A malformed stored JSON or a secret of the wrong shape reads as missing,
    // so a fresh root is generated and persisted (same posture as McpStore's load).
    this.secret = loaded ?? randomBytes(32).toString("base64url");
    this.key = deriveOverlayTicketKey(this.secret);
    this.currentSigner = createTicketSigner(this.key);
    this.persisted = !generated;
    if (!generated) {
      // #847: re-apply owner-only permissions to a secret file that already
      // exists, so a copied-in or chmod-loosened root does not sit world-readable.
      // Best-effort — tightenFile swallows its own errors and never adds a
      // failure path to construction.
      tightenFile(this.file);
    }
    if (generated) {
      // The first persist is a queued unit like any other. If it fails, the store
      // still runs on the generated secret in memory and the next rotate() first
      // writes the current root before churning to a new one.
      void this.enqueue(async () => {
        await writePrivateJson(this.file, { version: 1, secret: this.secret });
        this.persisted = true;
      }).catch(() => {
        this.log.warn("overlay root secret could not be persisted; it will be retried on the next rotation");
      });
    }
  }

  /** The current root secret. Never logged, never in a public state object. */
  rootSecret(): string {
    return this.secret;
  }

  /** The current ticket signing key, recomputed on rotation. Cached. */
  signingKey(): Buffer {
    // A copy, not the live buffer: a caller zeroing the returned buffer as
    // "cleanup" must not corrupt the key the signer holds.
    return Buffer.from(this.key);
  }

  /** The current ticket signer, rebuilt on rotation. */
  signer(): TicketSigner {
    return this.currentSigner;
  }

  /**
   * Constant-time check that `presented` is the current root secret. SHA-256
   * of both sides, compared with `timingSafeEqual` (the `matchingToken`
   * precedent), never `===` on the secret itself.
   */
  verifyRootKey(presented: string): boolean {
    if (presented.length === 0) return false;
    const presentedHash = createHash("sha256").update(presented).digest();
    const storedHash = createHash("sha256").update(this.secret).digest();
    return timingSafeEqual(presentedHash, storedHash);
  }

  /**
   * Replace the root secret: **write-then-swap** (design §2). The whole rotation
   * (generate → persist → swap) runs as one queued unit, so concurrent rotates
   * serialize behind one another and cannot interleave persist and swap. A failed
   * unit rejects only this `rotate()` call, leaves the in-memory secret and key
   * unchanged (fail-closed for the attempt), and does not affect later calls.
   *
   * If the current root was never persisted (a failed initial write), the unit
   * first writes the *current* secret to disk before writing its replacement, so
   * a restart never silently churns to a different root once a persist succeeded.
   */
  async rotate(): Promise<void> {
    await this.enqueue(async () => {
      if (!this.persisted) {
        await writePrivateJson(this.file, { version: 1, secret: this.secret });
        this.persisted = true;
      }
      const next = randomBytes(32).toString("base64url");
      await writePrivateJson(this.file, { version: 1, secret: next });
      this.secret = next;
      this.key = deriveOverlayTicketKey(next);
      this.currentSigner = createTicketSigner(this.key);
    });
  }

  /**
   * Queue one serialized unit. The result rejects for that unit's caller only:
   * `this.writing` is advanced to a promise that swallows the rejection, so a
   * failed unit never poisons the queue and later units still run.
   */
  private enqueue(run: () => Promise<void>): Promise<void> {
    const result = this.writing.then(run, run);
    this.writing = result.then(() => undefined, () => undefined);
    return result;
  }
}

/**
 * `HMAC-SHA256(secret, "stream-cleric/overlay-ticket-key/v1")`. Shared by the
 * desktop store (its root secret) and hosted mode (its signer key), so both
 * modes derive the ticket-signing key from the exact same string-to-key rule.
 */
export function deriveOverlayTicketKey(secret: string): Buffer {
  return createHmac("sha256", secret).update(KEY_CONTEXT).digest();
}

/** The stored secret, or null when the file is missing or its secret is the wrong shape. */
function readSecret(input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const row = input as Record<string, unknown>;
  if (row.version !== 1) return null;
  const secret = row.secret;
  return typeof secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(secret) ? secret : null;
}
