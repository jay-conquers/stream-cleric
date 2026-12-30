/**
 * Cantrip grant custody.
 *
 * The refresh token lives only in `cantrip-grant.json`, which is one of the
 * whole-file secrets in `secret-vault.ts`. Reads and writes go through the
 * same ConfigGuard / private-file discipline as the Twitch and Kick token
 * stores: private mode, durable write, sealed with the OS key store when one
 * is available. A sealed file this process cannot open is left on disk and
 * its refusal is surfaced; it is never replaced with plaintext.
 */

import fs from "node:fs";
import path from "node:path";
import { defaultConfigGuard, type ConfigGuard } from "../../shared/config-guard";
import { tightenFile, writePrivateJson } from "../../shared/private-file";
import { jsonObject } from "../../shared/record";

export const CANTRIP_GRANT_FILE = "cantrip-grant.json";

export interface CantripGrant {
  refreshToken: string;
  grantId: string;
  installName: string;
  scopes: string[];
  /** ISO 8601, stamped when the control plane approved the code. */
  linkedAt: string;
}

export class CantripGrantStore {
  readonly file: string;
  private lastNotice = "";

  constructor(
    dir: string,
    private readonly guard: ConfigGuard = defaultConfigGuard,
  ) {
    this.file = path.join(dir, CANTRIP_GRANT_FILE);
    tightenFile(this.file);
  }

  /**
   * The saved grant, or null. A sealed file this process cannot open also
   * returns null; `notice()` then holds the vault's refusal sentence.
   */
  load(): CantripGrant | null {
    const read = this.guard.readUserJson(this.file, { using: "not linked to Cantrip hosting" });
    if (read.kind === "ok") {
      this.lastNotice = "";
      return grantFrom(read.value);
    }
    this.lastNotice = read.kind === "missing" ? "" : read.notice;
    return null;
  }

  /** The vault refusal from the last read or write, or empty. */
  notice(): string {
    return this.lastNotice || this.guard.configNotice(this.file);
  }

  save(grant: CantripGrant): Promise<void> {
    this.guard.assertCanReplace(this.file);
    this.lastNotice = "";
    return writePrivateJson(this.file, grant).then(() => {
      this.guard.markReplaced(this.file);
    });
  }

  /** Remove the grant file. A sealed file this process cannot read stays. */
  clear(): void {
    if (!this.guard.canDelete(this.file)) {
      this.lastNotice = this.guard.configNotice(this.file);
      return;
    }
    this.lastNotice = "";
    try {
      fs.rmSync(this.file, { force: true });
    } catch {
      // Already gone.
    }
  }
}

function grantFrom(value: Record<string, unknown>): CantripGrant | null {
  const refreshToken = value.refreshToken;
  const grantId = value.grantId;
  const installName = value.installName;
  const linkedAt = value.linkedAt;
  const scopes = value.scopes;
  if (typeof refreshToken !== "string" || !refreshToken.trim()) return null;
  if (typeof grantId !== "string" || !grantId.trim()) return null;
  if (typeof installName !== "string" || !installName.trim()) return null;
  if (typeof linkedAt !== "string" || !linkedAt.trim()) return null;
  if (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === "string")) return null;
  return { refreshToken, grantId, installName, scopes: [...scopes], linkedAt };
}

/** Kept for callers that already hold a parsed row. */
export function cantripGrantFrom(value: unknown): CantripGrant | null {
  const row = jsonObject(value);
  return row ? grantFrom(row) : null;
}
