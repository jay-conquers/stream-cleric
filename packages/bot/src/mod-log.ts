import type { ModLogEntry, ModResult, ModTarget } from "./config.ts";
import { RecordRing, plainState } from "./record-ring.ts";
import type { BotStore } from "./store.ts";
import { asRecord } from "./values.ts";

/** How many entries the moderation log keeps. The same cap as the MCP audit ring. */
export const MOD_LOG_CAP = 1_000;

/** The shape bot-log.json is saved in. */
export const MOD_LOG_FILE = { version: 1 };

/**
 * The bot's moderation log. It keeps at most MOD_LOG_CAP entries, and it
 * saves them to bot-log.json beside bot.json. A restart loads what the file
 * holds, so the moderation record survives the bot going down.
 *
 * The file is private (mode 0600) through the store's write path. A missing
 * file, one an older build left, a damaged one, or a row missing a newer
 * field loads as far as it can: rows that cannot be read are left out and
 * the rest are kept.
 */
export class ModLog extends RecordRing<ModLogEntry> {
  constructor(store: BotStore, onError: (err: unknown) => void) {
    super(MOD_LOG_CAP, () => store.loadModLog(), (rows) => store.saveModLog(rows), onError);
  }
}

/** The entries in a bot-log.json value, oldest first and within the cap. A value of another shape is an empty log. */
export function readModLog(value: unknown): ModLogEntry[] {
  const row = asRecord(value);
  if (!row || row.version !== MOD_LOG_FILE.version || !Array.isArray(row.entries)) return [];
  return row.entries.flatMap(readEntry).slice(-MOD_LOG_CAP);
}

/** One stored entry. An entry missing one of the fields every entry has is left out; `before` and `after` are kept only when present and well shaped. */
function readEntry(value: unknown): ModLogEntry[] {
  const row = asRecord(value);
  if (!row || typeof row.t !== "number" || !Number.isFinite(row.t)) return [];
  if (typeof row.action !== "string" || typeof row.user !== "string" || typeof row.text !== "string" || typeof row.by !== "string") return [];
  const entry: ModLogEntry = { t: row.t, action: row.action, user: row.user, text: row.text, by: row.by };
  const before = plainState(row.before);
  if (before !== undefined) entry.before = before as ModTarget | null;
  const after = plainState(row.after);
  if (after !== undefined) entry.after = after as ModResult;
  return [entry];
}
