import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { ensurePrivateDir, readJson, writePrivateJson } from "../shared/private-file";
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

export class OverlayAuthStore {
  readonly file: string;
  private secret: string;
  private key: Buffer;
  private currentSigner: TicketSigner;
  /** The serialized write queue, mirroring McpStore's `writing` discipline. */
  private writing: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    ensurePrivateDir(dir);
    this.file = path.join(dir, "overlay-auth.json");
    const loaded = readSecret(readJson(this.file));
    const generated = loaded === null;
    // A malformed stored JSON or a secret of the wrong shape reads as missing,
    // so a fresh root is generated and persisted (same posture as McpStore's load).
    this.secret = loaded ?? randomBytes(32).toString("base64url");
    this.key = deriveKey(this.secret);
    this.currentSigner = createTicketSigner(this.key);
    if (generated) {
      this.writing = writePrivateJson(this.file, { version: 1, secret: this.secret }).catch(() => undefined);
    }
  }

  /** The current root secret. Never logged, never in a public state object. */
  rootSecret(): string {
    return this.secret;
  }

  /** The current ticket signing key, recomputed on rotation. Cached. */
  signingKey(): Buffer {
    return this.key;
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
   * Replace the root secret: **write-then-swap** (design §2). The new secret is
   * persisted through the write queue and awaited *before* the in-memory secret
   * and signing key are swapped. A crash between persist and swap leaves the new
   * secret on disk — which is what a restart loads, and the correct outcome; a
   * crash before persist leaves the old root everywhere. Rotation therefore
   * never resurrects the old root on restart.
   */
  async rotate(): Promise<void> {
    const next = randomBytes(32).toString("base64url");
    await this.persistSecret(next);
    this.secret = next;
    this.key = deriveKey(next);
    this.currentSigner = createTicketSigner(this.key);
  }

  private persistSecret(secret: string): Promise<void> {
    const file = { version: 1, secret };
    this.writing = this.writing.then(() => writePrivateJson(this.file, file));
    return this.writing;
  }
}

/** `HMAC-SHA256(rootSecret, "stream-cleric/overlay-ticket-key/v1")`. */
function deriveKey(secret: string): Buffer {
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
