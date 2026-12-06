import path from "node:path";
import { brand } from "../../shared/brand";
import { defaultConfigGuard, type ConfigGuard } from "../../shared/config-guard";
import { jsonObject } from "../../shared/record";
import { writePrivateJson } from "../../shared/private-file";

export const TIP_SEEN_MS = 48 * 60 * 60 * 1000;
const TIP_SEEN_CAP = 2_000;

/**
 * Ids of tips already handed to the action runner.
 * A newer file is left unchanged. A broken file is copied aside before a later save replaces it.
 */
export class TipSeen {
  private ids = new Map<string, number>();
  private writable = true;
  readonly problem: string;

  constructor(
    private readonly file: string,
    private readonly now: () => number,
    private readonly files: ConfigGuard = defaultConfigGuard,
  ) {
    const loaded = loadTipSeen(file, now(), files);
    this.ids = loaded.ids;
    this.writable = loaded.writable;
    this.problem = loaded.problem;
  }

  /** True the first time this id is seen inside 48 hours. */
  claim(id: string): boolean {
    const clean = id.trim();
    if (!clean || clean.length > 200) return false;
    const at = this.now();
    this.prune(at);
    const previous = this.ids.get(clean);
    if (previous !== undefined && at - previous < TIP_SEEN_MS && at - previous >= 0) return false;
    this.ids.set(clean, at);
    this.prune(at);
    this.save();
    return true;
  }

  private prune(at: number): void {
    for (const [id, seenAt] of this.ids) {
      if (at - seenAt >= TIP_SEEN_MS || at - seenAt < 0) this.ids.delete(id);
    }
    while (this.ids.size > TIP_SEEN_CAP) {
      const oldest = this.ids.keys().next().value;
      if (!oldest) break;
      this.ids.delete(oldest);
    }
  }

  private save(): void {
    if (!this.writable) return;
    this.files.assertCanReplace(this.file);
    const seen = [...this.ids].map(([id, at]) => ({ id, at }));
    void writePrivateJson(this.file, { version: 1, seen }).then(() => {
      this.files.markReplaced(this.file);
    });
  }
}

export function tipSeenFile(dir: string): string {
  return path.join(dir, "action-seen.json");
}

function loadTipSeen(file: string, now: number, files: ConfigGuard): { ids: Map<string, number>; writable: boolean; problem: string } {
  const read = files.readUserJson(file, { using: "an empty tip list" });
  if (read.kind === "missing") return { ids: new Map(), writable: true, problem: "" };
  if (read.kind === "blocked") return { ids: new Map(), writable: false, problem: read.notice };
  if (read.kind === "corrupt") return { ids: new Map(), writable: read.backupPath !== null, problem: read.notice };
  const row = read.value;
  if ("version" in row && (typeof row.version !== "number" || !Number.isInteger(row.version) || row.version > 1)) {
    const problem = `This tip memory was written by a newer ${brand.displayName}.`;
    files.protectFile(file, problem);
    return { ids: new Map(), writable: false, problem };
  }
  const ids = new Map<string, number>();
  const list = Array.isArray(row.seen) ? row.seen : [];
  for (const item of list) {
    const entry = jsonObject(item);
    if (!entry || typeof entry.id !== "string" || typeof entry.at !== "number") continue;
    if (!Number.isFinite(entry.at) || now - entry.at >= TIP_SEEN_MS || now - entry.at < 0) continue;
    ids.set(entry.id, entry.at);
  }
  return { ids, writable: true, problem: "" };
}
