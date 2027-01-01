/**
 * Token record for the built-in MCP server.
 * The secret is never stored. Grants and the opt-out default off.
 * Settings writes them. The confirmation dialog reads the same flags.
 */
import type { McpAuditAfter, McpAuditBefore } from "./mcp-tools";
import type { McpAskPushCall, McpAskReplyCall, McpCall } from "./mcp-policy";

/** The sentence under Act without asking. Ordinary language, not a legal paragraph. It names every kind of call that can run without a dialog. It is held to 600 characters, so a new power means tightening another phrase, never dropping one. */
export const MCP_ACT_WARNING =
  "Post/pin/speak as bot/you, run bot commands any args, overlays/widgets/goals/timers, layouts/scenes, ban/timeout/delete, unban, Shield, polls, webhooks opt-in, run/toggle/save/delete actions/commands/timers/sounds/hooks/redeems, edit/test alerts, test sounds/redeems/hooks/clips/Ask, edit stream/settings/Ask/blocklist/volumes, delete Ask profiles, clear memory, answer Ask, pause/resume/skip/clear speech/alerts, marker/panic, highlights start/cancel/retry/review/render/thumbnails/discard/approve/reject/export/publish, picks/titles, no confirmation. Leave this off unless you trust this assistant.";

/**
 * The guarded categories, in the order Settings shows them.
 *
 * Each row is one category: the key of its grant and of its "Don't ask for
 * this" opt-out, the Settings label, and one plain-language line on the tools
 * the category gates. This list is the only place the categories are named.
 * The grant and opt-out types, the defaults, the act-without-asking
 * reconciliation, the Settings patches, the token file's load, and the
 * Settings checkboxes are all built from it, so a category added here is
 * picked up by each of them.
 *
 * A detail says what the category's tools do. For a category whose tools have
 * not shipped it describes the family ("Tools that ...") and never names a
 * tool that is not there yet.
 */
export const MCP_CATEGORIES = [
  {
    key: "moderation",
    label: "Moderate chat",
    detail: "Delete, time out, ban, or unban a chat message, read and decide pending unban requests, or turn Shield Mode on or off.",
  },
  {
    key: "channel",
    label: "Edit the stream",
    detail: "Edit the stream title, category, and tags, post in chat as you, and create or edit channel point rewards. Testing a redeem or turning one on or off is always on for any token.",
  },
  {
    key: "deletes",
    label: "Delete saved items",
    detail: "Delete a redeem, a bot command, a bot timer, a sound timer, a saved action rule, a chat hook, an overlay layout, or an Ask profile, discard a highlights run, or remove a saved compilation moment or collection.",
  },
  {
    key: "speech",
    label: "Control speech",
    detail: "Change the speech settings, edit the Ask characters and their profiles, read or clear one profile's stored memory, or test one profile with a question.",
  },
  {
    key: "highlights",
    label: "Edit highlights",
    detail: "Save its picks, draft picks or titles with a model, submit or revise picks or titles as the streamer's agent, approve or reject the review, choose a thumbnail, or export its bundle. It also changes the non-path Highlights settings and the Reel and VOD thumbnail style profiles, with file paths reported only as set or not set. Starting, cancelling, or retrying a run, starting or rendering its review, and generating thumbnails before approval are always on for any token.",
  },
  {
    key: "overlays",
    label: "Change the overlay",
    detail: "Change the saved event alerts, change the scene map, or create, duplicate, or rename saved layouts. Testing an alert, pressing a widget's button, showing a saved layout, resetting a goal, or starting, pausing, or resetting a timer is always on for any token.",
  },
  {
    key: "botconfig",
    label: "Change bot setup",
    detail: "Create or edit saved action rules, bot commands, bot timers, sound timers, and chat hooks, turn commands and timers on or off, start, stop, or restart the embedded bot, and change other bot settings. Running a bot command or an action, or turning actions on or off, is always on for any token.",
  },
  {
    key: "settings",
    label: "Change app settings",
    detail: "Change app settings such as the channel ids, overlay port, chat feed, platforms, appearance, alert and shoutout volumes, and the poll graph style. Starting, ending, cancelling, rerunning, or announcing a poll, and showing or hiding the poll graph, are always on for any token.",
  },
  {
    key: "safety",
    label: "Change safety rules",
    detail: "Replace the shared blocked-word list that bot chat filters, Speech, and Ask enforce, read the assistant audit log, or export it in full.",
  },
] as const;

/** A guarded category's key. It is the key of that category's grant and of its opt-out. */
export type McpCategoryKey = (typeof MCP_CATEGORIES)[number]["key"];

/** One flag per guarded category. A grant row and an opt-out row both hold these. */
export type McpCategoryFlags = { [Category in McpCategoryKey]: boolean };

/** One grant per guarded category, and the Ask grant. Ask does not turn the others on. */
export type McpGrants = { [Flag in McpCategoryKey | "ask"]: boolean };

/** Act without asking, and one "Don't ask for this" opt-out per guarded category. */
export type McpOptOut = { [Flag in McpCategoryKey | "actWithoutAsking"]: boolean };

/**
 * The two per-token allowances Settings writes. They are not grants and not
 * opt-outs: no tool takes either as an argument, and no tool can read or
 * change them. Absent on the record means off.
 */
export interface McpAllow {
  /** Skip the confirmation for chat_send_self only. The message still posts as the streamer. */
  allowChatAsSelf: boolean;
  /** Let action steps name a web address that is not already saved. Files stay reuse-only. */
  allowNewWebhooks: boolean;
}

export interface McpTokenRecord {
  id: string;
  label: string;
  /** SHA-256 hex of the secret. The secret itself is not stored. */
  digest: string;
  createdAt: number;
  grants: McpGrants;
  optOut: McpOptOut;
  /**
   * When a request last authenticated with this token, in ms since the epoch.
   * Absent until the first use, which is also how a row written before this
   * field existed loads.
   */
  lastUsedAt?: number;
  /**
   * When this token stops working, in ms since the epoch. Absent until the
   * person sets one in Settings, which is also how a row written before this
   * field existed loads: a token with no expiry never expires.
   */
  expiresAt?: number;
  /**
   * Skip the chat_send_self confirmation for this token. Absent means off,
   * which is also how a row written before this field existed loads. Only
   * Settings writes it; no MCP call carries it.
   */
  allowChatAsSelf?: boolean;
  /**
   * Let action steps use a new webhook address. Absent means off, which is
   * also how a row written before this field existed loads. Only Settings
   * writes it; no MCP call carries it.
   */
  allowNewWebhooks?: boolean;
}

export interface McpFile {
  version: 1;
  enabled: boolean;
  tokens: McpTokenRecord[];
  /**
   * A per-install secret, 32 random bytes as hex, generated once and kept in
   * this private file. Media and source ids are HMACs under it. It is not a
   * Settings field, never crosses to an agent, and is never logged.
   */
  secret?: string;
}

/**
 * One audit row Settings may show. No secret and no digest.
 * The last five fields are optional: an entry written before a field existed
 * simply lacks it, and a record that has nothing to put in one leaves it out.
 */
export interface McpAuditView {
  at: number;
  label: string;
  tool: string;
  summary: string;
  result: "ok" | "error" | "denied" | "timed out";
  confirm: "skipped" | "allowed" | "denied" | "timed out" | "none";
  /**
   * Correlation id. Every call one token makes during one app run shares
   * it, and a call inside a real MCP session uses that session's id instead.
   */
  session?: string;
  /**
   * The complete validated call, for a write or for a reply to an Ask
   * question, or a question pushed to the Ask sessions. A refused or
   * rate-limited call has none to keep, and neither does a read.
   */
  args?: McpCall | McpAskReplyCall | McpAskPushCall;
  /** The failure's own message, redacted and scrubbed. Only on a record made because a call threw. */
  error?: string;
  /** What a state-changing call was about to change, read right before it ran. null when the desk no longer had it. */
  before?: McpAuditBefore | null;
  /** What the call left behind. A call that threw has no after, because the desk did not say. */
  after?: McpAuditAfter | null;
  /**
   * A monotonic sequence number, assigned as entries are recorded so eviction
   * from the ring is detectable (a gap in the sequence is a dropped entry).
   * An entry written before this field existed loads without it.
   */
  seq?: number;
}

/** What Settings may show. No digest and no secret. */
export interface McpPublicToken {
  id: string;
  label: string;
  createdAt: number;
  grants: McpGrants;
  optOut: McpOptOut;
  /** When a request last authenticated with this token, in ms. null until the first use. */
  lastUsedAt: number | null;
  /** When this token stops working, in ms. null until the person sets one in Settings. */
  expiresAt: number | null;
  /** Whether chat_send_self may skip its confirmation for this token. Off unless Settings turned it on. */
  allowChatAsSelf: boolean;
  /** Whether action steps may use a new webhook address. Off unless Settings turned it on. */
  allowNewWebhooks: boolean;
}

export interface McpPublicState {
  enabled: boolean;
  tokens: McpPublicToken[];
}

export interface McpStatusPlatform {
  enabled: boolean;
  loggedIn: boolean;
  login: string | null;
  live: boolean;
}

export interface McpStatus {
  platforms: {
    twitch: McpStatusPlatform;
    youtube: McpStatusPlatform;
    kick: McpStatusPlatform;
  };
  obs: { connected: boolean };
  bot: { placement: "in-process" | "remote" };
}

export const MCP_RECENT_CAP = 50;
export const MCP_BODY_MAX = 32 * 1024;
export const MCP_TOKEN_CAP = 16;
export const MCP_LABEL_MAX = 80;
/**
 * How often one token's last-used time is written to the file on its own. A use
 * within this window of that token's last such write only moves the time in
 * memory, and the next write of the file, whatever caused it, carries it.
 */
export const MCP_LAST_USED_WRITE_MS = 60_000;

export const MCP_INSTRUCTIONS =
  "This server is on loopback only. Guarded tools may be hidden. A refused call may be waiting on the person at the PC.";

export function defaultMcpGrants(): McpGrants {
  return { ...categoryFlags(() => false), ask: false };
}

export function defaultMcpOptOut(): McpOptOut {
  return { actWithoutAsking: false, ...categoryFlags(() => false) };
}

/** One flag per category, each set by `flag` for its category key. */
function categoryFlags(flag: (key: McpCategoryKey) => boolean): McpCategoryFlags {
  // Every category is set by the loop, so the row is complete by the time it is returned.
  const flags = {} as McpCategoryFlags;
  for (const { key } of MCP_CATEGORIES) flags[key] = flag(key);
  return flags;
}

export function emptyMcpFile(): McpFile {
  return { version: 1, enabled: false, tokens: [] };
}

export function publishMcpState(file: McpFile): McpPublicState {
  return {
    enabled: file.enabled,
    tokens: file.tokens.map((token) => ({
      id: token.id,
      label: token.label,
      createdAt: token.createdAt,
      grants: { ...token.grants },
      optOut: { ...token.optOut },
      lastUsedAt: token.lastUsedAt ?? null,
      expiresAt: token.expiresAt ?? null,
      allowChatAsSelf: token.allowChatAsSelf === true,
      allowNewWebhooks: token.allowNewWebhooks === true,
    })),
  };
}

/**
 * Act without asking turns every category's finer box on, and turning it off clears them.
 * Unchecking one finer box turns the big one off and leaves the others as they are.
 */
export function nextMcpOptOut(current: McpOptOut, patch: Partial<McpOptOut>): McpOptOut {
  const asked = mcpOptOutPatch(patch);
  if (asked.actWithoutAsking === true) {
    return { actWithoutAsking: true, ...categoryFlags(() => true) };
  }
  if (asked.actWithoutAsking === false) {
    return { actWithoutAsking: false, ...categoryFlags((key) => asked[key] === true) };
  }
  const next: McpOptOut = {
    actWithoutAsking: current.actWithoutAsking,
    ...categoryFlags((key) => asked[key] ?? current[key]),
  };
  if (current.actWithoutAsking && MCP_CATEGORIES.some(({ key }) => asked[key] === false)) {
    next.actWithoutAsking = false;
  }
  return next;
}

/** Every key a grant patch may carry: one per category, then Ask. */
const GRANT_KEYS: readonly (keyof McpGrants)[] = [...MCP_CATEGORIES.map(({ key }) => key), "ask"];
/** Every key an opt-out patch may carry: Act without asking, then one per category. */
const OPT_OUT_KEYS: readonly (keyof McpOptOut)[] = ["actWithoutAsking", ...MCP_CATEGORIES.map(({ key }) => key)];
/** Every key an allowance patch may carry. Settings is the only writer. */
const ALLOW_KEYS: readonly (keyof McpAllow)[] = ["allowChatAsSelf", "allowNewWebhooks"];

/** Category grants and the Ask grant. Ask does not turn the others on. */
export function mcpGrantPatch(input: unknown): Partial<McpGrants> {
  return boolPatch(input, GRANT_KEYS);
}

/** Opt-out flags the Settings screen can change. */
export function mcpOptOutPatch(input: unknown): Partial<McpOptOut> {
  return boolPatch(input, OPT_OUT_KEYS);
}

/**
 * The two allowances the Settings screen can change. Only literal booleans
 * are taken, so a malformed patch leaves the field as it was. This is the one
 * validator those fields move through; no tool or planner calls it.
 */
export function mcpAllowPatch(input: unknown): Partial<McpAllow> {
  return boolPatch(input, ALLOW_KEYS);
}

/** The entries that match every set filter. A row type with extra fields keeps them. */
export function filterMcpAudit<T extends McpAuditView>(
  entries: readonly T[],
  filter: { label?: string; tool?: string; result?: string; session?: string },
): T[] {
  return entries.filter((entry) => {
    if (filter.label && entry.label !== filter.label) return false;
    if (filter.tool && entry.tool !== filter.tool) return false;
    if (filter.result && entry.result !== filter.result) return false;
    if (filter.session && entry.session !== filter.session) return false;
    return true;
  });
}

function boolPatch<K extends string>(input: unknown, keys: readonly K[]): Partial<Record<K, boolean>> {
  const row = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const patch: Partial<Record<K, boolean>> = {};
  for (const key of keys) {
    const value = row[key];
    if (value === true || value === false) patch[key] = value;
  }
  return patch;
}
