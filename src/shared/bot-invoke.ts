/**
 * One bot command run through the bot engine's synthetic door (#580).
 * The desk and the bot both use these shapes; neither imports the other's
 * files for them.
 */
import type { UserLevel } from "./bot-model.ts";

/**
 * What became of one attempted command, as the engine itself reported it.
 * The first six are ordinary answers: the caller is told what happened and
 * is not handed an error. `engine-error` is reported as an error.
 */
export const BOT_INVOKE_OUTCOMES = [
  "fired",
  "on-cooldown",
  "permission-refused",
  "filter-refused",
  "unknown-command",
  "disabled-command",
  "engine-error",
] as const;

export type BotInvokeOutcomeName = (typeof BOT_INVOKE_OUTCOMES)[number];

/** The bot chat filters, as the engine names them when one catches a line. */
export const BOT_INVOKE_FILTERS = ["link", "caps", "symbols", "blacklist"] as const;
export type BotInvokeFilter = (typeof BOT_INVOKE_FILTERS)[number];

export interface BotInvokeOutcome {
  outcome: BotInvokeOutcomeName;
  /** The platform the command was tried on. */
  platform: string;
  /** The name that ran, or the name that was asked for, folded the way the engine folds names. */
  command: string;
  /** For a command that ran: whether the engine ran a saved command or one of its built-ins. */
  kind?: "custom" | "built-in";
  /** For a command that ran: each line the bot posted, in order. Never part of the audit row. */
  sent?: string[];
  /** For on-cooldown: whole seconds until the command can run again. */
  remainingSec?: number;
  /** For on-cooldown: which cooldown still blocks, the one with the longer time left. */
  cooldown?: "global" | "user";
  /** For a permission refusal of a saved command: the level it needs. */
  needs?: UserLevel;
  /**
   * For a permission refusal that is not about a level. `excluded-moderation`
   * names a built-in on a moderation path, which this door never runs whatever
   * level the sender has.
   */
  reason?: "excluded-moderation";
  /** For filter-refused: which bot chat filter would have caught the line. */
  filter?: BotInvokeFilter;
  /** For engine-error: what went wrong, already safe to show. */
  detail?: string;
}

/**
 * Why the bot could not take the line at all. No command was tried, so there
 * is no outcome: these are the posting path's own reasons, the same ones a
 * failed chat post reports.
 */
export const BOT_INVOKE_REFUSALS = ["bot-stopped", "platform-off", "cannot-send", "no-account"] as const;
export type BotInvokeRefusal = (typeof BOT_INVOKE_REFUSALS)[number];

export type BotInvokeResult = { ok: true; outcome: BotInvokeOutcome } | { ok: false; reason: BotInvokeRefusal };

/** What the desk hands the bot: one platform, one command, its argument, and the label of the assistant that asked. */
export interface BotInvokeInput {
  platform: string;
  /** The command name or alias, with no leading `!`. */
  command: string;
  args: string;
  /** The calling token's label, already scrubbed by the desk. Never a call argument. */
  by: string;
}

const OUTCOMES = new Set<string>(BOT_INVOKE_OUTCOMES);
const REFUSALS = new Set<string>(BOT_INVOKE_REFUSALS);
const FILTERS = new Set<string>(BOT_INVOKE_FILTERS);
const LEVELS = new Set<string>(["everyone", "regular", "sub", "vip", "mod", "broadcaster"]);

/**
 * Whether a value is one bot answer in the shape this desk reads. A bot with
 * a different version, or a proxy error page answering 200, fails here
 * instead of reaching the caller as a cast. Fields a newer bot adds are
 * ignored, not rejected.
 */
export function isBotInvokeResult(value: unknown): value is BotInvokeResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (typeof row.reason === "string") return row.ok === false && REFUSALS.has(row.reason);
  if (row.ok !== true) return false;
  const outcome = row.outcome;
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) return false;
  const item = outcome as Record<string, unknown>;
  if (typeof item.outcome !== "string" || !OUTCOMES.has(item.outcome)) return false;
  if (typeof item.platform !== "string" || typeof item.command !== "string") return false;
  if (item.kind !== undefined && item.kind !== "custom" && item.kind !== "built-in") return false;
  if (item.sent !== undefined && !(Array.isArray(item.sent) && item.sent.every((line) => typeof line === "string"))) return false;
  if (item.remainingSec !== undefined && !(typeof item.remainingSec === "number" && Number.isFinite(item.remainingSec))) return false;
  if (item.cooldown !== undefined && item.cooldown !== "global" && item.cooldown !== "user") return false;
  if (item.needs !== undefined && !LEVELS.has(String(item.needs))) return false;
  if (item.reason !== undefined && item.reason !== "excluded-moderation") return false;
  if (item.filter !== undefined && !FILTERS.has(String(item.filter))) return false;
  if (item.detail !== undefined && typeof item.detail !== "string") return false;
  return true;
}

/**
 * The tag a synthetic invocation leaves in the bot log's `by` field:
 * `synthetic:` and the calling assistant's label. The label is scrubbed here
 * again, because the bot re-checks whatever the desk sent: one line, no
 * control characters, at most 80 characters. A label that scrubs to nothing
 * leaves the bare tag, which still says the line was synthetic.
 */
export const SYNTHETIC_TAG_PREFIX = "synthetic:";

/** One line: every control character, newlines included, becomes a space. */
export function singleLine(value: string): string {
  let text = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    text += code < 32 || code === 127 ? " " : char;
  }
  return text;
}

export function syntheticTag(label: string): string {
  const clean = singleLine(label).replace(/\s+/g, " ").trim().slice(0, 80).trim();
  return clean ? `${SYNTHETIC_TAG_PREFIX}${clean}` : SYNTHETIC_TAG_PREFIX;
}
