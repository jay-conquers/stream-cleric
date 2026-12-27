import { redactTextDeep, redactUrl } from "../../../src/shared/redact.ts";
import type { BotCommand, BotTimer, ChatHook } from "./config.ts";
import { RecordRing, plainState } from "./record-ring.ts";
import type { BotStore } from "./store.ts";
import { asRecord } from "./values.ts";

/**
 * The part of the bot's config a change touched. `extras` is the thanks,
 * shoutout, and quotes settings: the desk and the API edit them through the
 * same routes as commands and timers, so they are recorded the same way.
 */
export type BotChangeArea = "commands" | "timers" | "filters" | "hooks" | "accounts" | "platforms" | "import" | "extras" | "regulars";

/**
 * What happened. `add`, `update`, and `delete` are one row or one setting.
 * `replace` is a whole list or area swapped at once, which is what an import
 * does. An import that only appended rows is an `add`.
 */
export type BotChangeOp = "add" | "update" | "delete" | "replace";

/**
 * The layer a change came through: `api` is the HTTP API with the bot key,
 * `portal` is a browser session on the moderator portal, `desk` is the
 * desktop app, and `import` is an import flow that reached the bot without a
 * layer of its own (the desk's import wizard, a channel-point import).
 */
export type BotChangeVia = "api" | "portal" | "desk" | "import";

/**
 * The `via` an edit is recorded as when its caller does not pass one.
 *
 * The HTTP API and the portal name their layer on every edit. The desk's bot
 * ops call the editing methods directly and pass none, so a call without a
 * `via` came through the desk. The assistant and the MCP tools reach these
 * methods through those same ops, so an edit they make is recorded as the
 * desk's too: that is the layer it came through.
 *
 * A desk linked to a server bot is one case the server cannot tell apart.
 * Its edits arrive there through the HTTP API with the bot key, like a
 * script's, so the server records them as `api`.
 */
export const VIA_DESK: BotChangeVia = "desk";

/**
 * The `via` an import is recorded as when its caller does not pass one. The
 * import wizard, a channel-point import, and a YouTube login the desk hands
 * the bot all end in an import method without naming a layer: the flow they
 * came through is an import. The API import routes name the API.
 */
export const VIA_IMPORT: BotChangeVia = "import";

/**
 * One change to the bot's config: what changed, from what, to what, when,
 * and through which layer. The layer is the nearest thing to "who": the
 * record does not name a person. `before` is what it was and `after` is what
 * it is now. `before` is left out when there was nothing before (an add),
 * and `after` when nothing is left (a delete).
 */
export interface BotChangeEntry {
  t: number;
  area: BotChangeArea;
  op: BotChangeOp;
  /** What changed, for a person reading the record: a command's name, the settings object, the import's source. */
  name: string;
  before?: unknown;
  after?: unknown;
  via: BotChangeVia;
}

/** A change the mutation layer hands to the record. The record adds the time. */
export type BotChange = Omit<BotChangeEntry, "t">;

/** How many entries bot-changes.json keeps. */
export const BOT_CHANGE_CAP = 1_000;

/** The shape bot-changes.json is saved in. */
export const BOT_CHANGE_FILE = { version: 1 };

const AREAS: readonly string[] = ["commands", "timers", "filters", "hooks", "accounts", "platforms", "import", "extras", "regulars"];
const OPS: readonly string[] = ["add", "update", "delete", "replace"];
const VIAS: readonly string[] = ["api", "portal", "desk", "import"];

/**
 * The bot's change record. It keeps at most BOT_CHANGE_CAP entries, and it
 * saves them to bot-changes.json beside bot.json. Every edit to the bot's
 * config is recorded here once, at the mutation layer, whichever of the
 * API, the portal, or the desk it came through.
 *
 * The file is private (mode 0600) through the store's write path, and it
 * loads like the moderation log does: a missing, older, or damaged file
 * loads as far as it can.
 */
export class BotChangeLog extends RecordRing<BotChangeEntry> {
  constructor(store: BotStore, onError: (err: unknown) => void) {
    // A change's values are prose as often as they are URLs. The value-shaped
    // scrub removes a webhook URL pasted into a response text, not only a
    // secret-shaped key (#816).
    super(BOT_CHANGE_CAP, () => store.loadChangeLog(), (rows) => store.saveChangeLog(rows), onError, redactTextDeep);
  }
}

/** The entries in a bot-changes.json value, oldest first and within the cap. A value of another shape is an empty record. */
export function readChangeLog(value: unknown): BotChangeEntry[] {
  const row = asRecord(value);
  if (!row || row.version !== BOT_CHANGE_FILE.version || !Array.isArray(row.entries)) return [];
  return row.entries.flatMap(readChange).slice(-BOT_CHANGE_CAP);
}

/** One stored entry. A row whose area, op, or via is not one this build knows is left out, rather than guessed at. */
function readChange(value: unknown): BotChangeEntry[] {
  const row = asRecord(value);
  if (!row || typeof row.t !== "number" || !Number.isFinite(row.t) || typeof row.name !== "string") return [];
  if (!oneOf(AREAS, row.area) || !oneOf(OPS, row.op) || !oneOf(VIAS, row.via)) return [];
  const entry: BotChangeEntry = { t: row.t, area: row.area as BotChangeArea, op: row.op as BotChangeOp, name: row.name, via: row.via as BotChangeVia };
  const before = plainState(row.before);
  if (before !== undefined) entry.before = before;
  const after = plainState(row.after);
  if (after !== undefined) entry.after = after;
  return [entry];
}

function oneOf(list: readonly string[], value: unknown): boolean {
  return typeof value === "string" && list.includes(value);
}

const REDACTED = "[redacted]";
/** A path segment this long is not a route word. A route is made of short words such as api, webhooks, and services. */
const LONG_SEGMENT = 12;
/** A path segment that is an id: all digits, and long enough to be one. */
const ID_SEGMENT = /^\d{10,}$/;

/**
 * A webhook URL for a change record: its host and the shape of its path.
 *
 * This is stricter than redactDeep's URL rule, which keeps the whole path.
 * A webhook's secret can be the path itself. Discord puts one in
 * /api/webhooks/<id>/<token>, and Slack in /services/<a>/<b>/<token>.
 *
 * The query string and any name or password are dropped, as redactUrl drops
 * them. Then every path segment that could carry a credential is replaced
 * with a marker, whatever its characters: one that is 12 or more characters
 * long, or one that is all digits and at least 10 long. Route words such as
 * api, webhooks, and services stay, so the record still shows which service
 * and which route the hook uses. The rule reads each segment after decoding
 * it, and a segment that is encoded badly, or more than once, is replaced
 * too. A value that is not a URL goes through redactUrl.
 */
export function redactUrlShape(value: string): string {
  let host = "";
  let segments: string[] = [];
  try {
    const url = new URL(value);
    host = url.host;
    segments = url.pathname.split("/").map(shapeSegment);
  } catch {
    return redactUrl(value);
  }
  if (!host) return redactUrl(value);
  return `${host}${segments.join("/")}`;
}

function shapeSegment(segment: string): string {
  let text: string;
  try {
    text = decodeURIComponent(segment);
  } catch {
    return REDACTED;
  }
  // A percent sign left after one decoding was encoded again. No route does that.
  if (text.includes("%")) return REDACTED;
  return text.length >= LONG_SEGMENT || ID_SEGMENT.test(text) ? REDACTED : segment;
}

/** A command as an edit changes it. The use counter is left out: chat raises it on the saved row, and no edit sets it. */
export function commandRecord(row: BotCommand): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    response: row.response,
    enabled: row.enabled,
    cooldownSec: row.cooldownSec,
    userCooldownSec: row.userCooldownSec,
    level: row.level,
    aliases: [...row.aliases],
    keywords: [...(row.keywords ?? [])],
    platforms: row.platforms,
    // A counter is an editor-set flag worth recording when it is on; a text
    // command leaves it out, the way the use counter is always left out.
    ...(row.counter === true ? { counter: true } : {}),
  };
}

/** A timer as an edit changes it. The schedule the chat engine advances is left out. */
export function timerRecord(row: BotTimer): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    messages: [...row.messages],
    mode: row.mode,
    intervalSec: row.intervalSec,
    minChatLines: row.minChatLines,
    offlineIntervalSec: row.offlineIntervalSec,
    offlineMinChatLines: row.offlineMinChatLines,
    platforms: row.platforms,
  };
}

/**
 * A hook for a record. Its URL is reduced to the host and the shape of the
 * path (redactUrlShape). Its signing secret is left as it is for redactDeep,
 * which marks any value under that key, so the record shows that a secret is
 * set and never the secret.
 */
export function hookRecord(hook: ChatHook): Record<string, unknown> {
  return {
    id: hook.id,
    name: hook.name,
    enabled: hook.enabled,
    trigger: hook.trigger,
    keywords: [...hook.keywords],
    url: redactUrlShape(hook.url),
    method: hook.method,
    secret: hook.secret,
    timeoutMs: hook.timeoutMs,
    cooldownSec: hook.cooldownSec,
    userCooldownSec: hook.userCooldownSec,
    level: hook.level,
    reply: hook.reply,
    allowBroadcaster: hook.allowBroadcaster,
    platforms: hook.platforms,
  };
}

/**
 * How a list of rows changed: the rows that left and the rows that arrived.
 * A record holds these instead of both whole lists, so a long list stays a
 * short record and still names every row that changed.
 */
export function listRecord<T>(before: readonly T[], after: readonly T[], key: (row: T) => string): { removed: T[]; added: T[] } {
  const was = new Map(before.map((row) => [key(row), row]));
  const now = new Map(after.map((row) => [key(row), row]));
  return {
    removed: [...was.values()].filter((row) => !now.has(key(row))),
    added: [...now.values()].filter((row) => !was.has(key(row))),
  };
}
