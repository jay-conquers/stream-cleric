import fs from "node:fs";
import path from "node:path";
import { defaultConfigGuard, type ConfigGuard } from "../shared/config-guard";
import { tightenFile, writePrivateJson } from "../shared/private-file";

export interface StoredTokens {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  userId: string;
  login: string;
}

export class TokenStore {
  readonly file: string;
  current: StoredTokens | null = null;

  constructor(
    dir: string,
    private readonly files: ConfigGuard = defaultConfigGuard,
  ) {
    this.file = path.join(dir, "tokens.json");
    tightenFile(this.file);
    this.current = this.read();
  }

  save(tokens: StoredTokens): Promise<void> {
    this.files.assertCanReplace(this.file);
    this.current = tokens;
    return writePrivateJson(this.file, tokens).then(() => {
      this.files.markReplaced(this.file);
    });
  }

  clear(): void {
    this.current = null;
    if (!this.files.canDelete(this.file)) return;
    try {
      fs.unlinkSync(this.file);
    } catch {
      // Already gone.
    }
  }

  private read(): StoredTokens | null {
    const read = this.files.readUserJson(this.file, { using: "a signed-out session" });
    if (read.kind !== "ok") return null;
    const raw = read.value;
    const row = raw as Partial<StoredTokens>;
    if (
      typeof row.accessToken !== "string" ||
      typeof row.refreshToken !== "string" ||
      typeof row.clientId !== "string" ||
      typeof row.userId !== "string" ||
      typeof row.login !== "string" ||
      !Array.isArray(row.scopes)
    ) {
      return null;
    }
    return {
      clientId: row.clientId,
      accessToken: row.accessToken,
      refreshToken: row.refreshToken,
      expiresAt: typeof row.expiresAt === "number" ? row.expiresAt : 0,
      scopes: row.scopes.filter((scope): scope is string => typeof scope === "string"),
      userId: row.userId,
      login: row.login,
    };
  }
}
