import crypto from "node:crypto";
import { readJson, writePrivateJson } from "../../../src/shared/private-file.ts";

export type PortalRole = "owner" | "moderator";

export interface PortalSession {
  userId: string;
  login: string;
  role: PortalRole;
  expiresAt: number;
}

interface StoredSession extends PortalSession {
  idHash: string;
}

const MAX_SESSIONS = 200;
export const PORTAL_SESSION_MS = 12 * 60 * 60 * 1000;

/** SHA-256 of the cookie id. The file stores this, not the cookie. */
export function hashSessionId(id: string): string {
  return crypto.createHash("sha256").update(id).digest("hex");
}

/**
 * Portal logins for one bot data folder.
 * The map key is the hash of the session id. An omitted file keeps the logins in memory only.
 */
export class PortalSessions {
  private readonly sessions = new Map<string, PortalSession>();
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string | undefined,
    nowMs: number,
  ) {
    if (!file) return;
    for (const row of readStored(file, nowMs)) this.sessions.set(row.idHash, row);
  }

  issue(user: { userId: string; login: string; role: PortalRole }, nowMs: number, secret: string): string {
    const id = crypto.randomBytes(32).toString("base64url");
    this.sweep(nowMs);
    if (this.sessions.size >= MAX_SESSIONS) this.dropSoonest();
    this.sessions.set(hashSessionId(id), {
      userId: user.userId,
      login: user.login,
      role: user.role,
      expiresAt: nowMs + PORTAL_SESSION_MS,
    });
    this.remember();
    return sealSession(id, secret);
  }

  /** Resolves when the latest session file write has finished. A failed write is kept in memory. */
  whenSaved(): Promise<void> {
    return this.saving;
  }

  read(id: string, nowMs: number): PortalSession | null {
    if (id.length < 32) return null;
    const key = hashSessionId(id);
    const session = this.sessions.get(key);
    if (!session) return null;
    if (!Number.isFinite(session.expiresAt) || session.expiresAt <= nowMs) {
      this.sessions.delete(key);
      this.remember();
      return null;
    }
    return session;
  }

  /**
   * The live logins as plain values, never the id hash, sorted by login then
   * userId so callers and tests are deterministic. Expired rows are swept
   * first, which also persists the sweep.
   */
  list(nowMs: number): PortalSession[] {
    this.sweep(nowMs);
    return [...this.sessions.values()]
      .map((session) => ({ userId: session.userId, login: session.login, role: session.role, expiresAt: session.expiresAt }))
      .sort((a, b) => (a.login === b.login ? compare(a.userId, b.userId) : compare(a.login, b.login)));
  }

  /** Drops every login held by one user and returns how many went. Zero is a normal outcome. */
  deleteByUser(userId: string): number {
    let removed = 0;
    for (const [key, session] of this.sessions) {
      if (session.userId !== userId) continue;
      this.sessions.delete(key);
      removed += 1;
    }
    if (removed > 0) this.remember();
    return removed;
  }

  delete(id: string): void {
    if (id.length < 32) return;
    if (!this.sessions.delete(hashSessionId(id))) return;
    this.remember();
  }

  /** Drops every login at once, the caller's included, and saves the empty list. */
  clear(): void {
    if (this.sessions.size === 0) return;
    this.sessions.clear();
    this.remember();
  }

  sweep(nowMs: number): void {
    let dropped = false;
    for (const [key, session] of this.sessions) {
      if (session.expiresAt <= nowMs) {
        this.sessions.delete(key);
        dropped = true;
      }
    }
    if (dropped) this.remember();
  }

  private dropSoonest(): void {
    let soonest = "";
    let expiry = Infinity;
    for (const [key, session] of this.sessions) {
      if (session.expiresAt < expiry) {
        soonest = key;
        expiry = session.expiresAt;
      }
    }
    if (soonest) this.sessions.delete(soonest);
  }

  private remember(): void {
    if (!this.file) return;
    const file = this.file;
    const rows: StoredSession[] = [...this.sessions.entries()].map(([idHash, session]) => ({ idHash, ...session }));
    const pending = writePrivateJson(file, rows).catch(() => {
      // This process still has the login. The next successful save replaces the file.
    });
    this.saving = this.saving.then(() => pending);
  }
}

/** Plain code-unit ordering, so the list does not depend on the host locale. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sealSession(id: string, secret: string): string {
  const sig = crypto.createHmac("sha256", secret).update(id).digest("base64url");
  return `${id}.${sig}`;
}

function readStored(file: string, nowMs: number): StoredSession[] {
  const raw = readJson(file);
  if (!Array.isArray(raw)) return [];
  const rows: StoredSession[] = [];
  for (const item of raw) {
    const row = storedRow(item, nowMs);
    if (row) rows.push(row);
    if (rows.length >= MAX_SESSIONS) break;
  }
  return rows;
}

function storedRow(item: unknown, nowMs: number): StoredSession | null {
  if (!item || typeof item !== "object") return null;
  const row = item as Record<string, unknown>;
  const idHash = typeof row.idHash === "string" ? row.idHash : "";
  const userId = typeof row.userId === "string" ? row.userId : "";
  const login = typeof row.login === "string" ? row.login : "";
  const role = row.role === "owner" || row.role === "moderator" ? row.role : null;
  const expiresAt = typeof row.expiresAt === "number" ? row.expiresAt : NaN;
  if (!/^[a-f0-9]{64}$/.test(idHash) || !userId || userId.length > 40 || !login || login.length > 40 || !role) return null;
  if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) return null;
  return { idHash, userId, login, role, expiresAt };
}
