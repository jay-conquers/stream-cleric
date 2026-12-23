/**
 * Which MCP calls exist, which ones a token may see, and which arguments are refused.
 * The dialog, the rate limit, and the audit ring all use this list.
 * Ask tools are listed only while the Ask grant is on. They are never confirmed.
 */

import { scrubPublicText } from "./event-frame";
import { redact } from "./redact";
import type { McpCategoryKey, McpGrants, McpOptOut } from "./mcp";
import { ASK_TOOL_NAMES, GUARDED_TOOL_NAMES, LIVE_TOOL_NAMES, LOCAL_TOOL_NAMES, MCP_CATEGORY_QUERY_MAX, READ_TOOL_NAMES } from "./mcp-tools";
import { TIMEOUT_LIMIT_SECONDS } from "./moderation";
import { POLL_GRAPH_LABELS, POLL_GRAPH_STYLES, type PollGraphStyle } from "./poll-graph";
import {
  POLL_DURATION_MAX_SEC,
  POLL_DURATION_MIN_SEC,
  POLL_MAX_OPTIONS,
  POLL_MIN_OPTIONS,
  POLL_OPTION_LIMIT,
  POLL_QUESTION_LIMIT,
  type PollDraft,
} from "./polls";
import type { PlatformStreamDraft, StreamEditRequest } from "./stream-edit";

export const MCP_CONFIRM_MS = 60_000;
/** Entries the audit ring keeps. The file loads every entry it has, up to this many. */
export const MCP_AUDIT_CAP = 1000;
/** Longest failure message one audit entry keeps. The list summary stays at 180. */
export const MCP_AUDIT_ERROR_MAX = 2000;
export const MCP_RATE_WINDOW_MS = 60_000;
export const MCP_CHAT_SUMMARY = 80;
/**
 * Longest line tts_speak accepts. The injection path's external client cuts a
 * manual line at 500 characters, and chat_send uses the same cap; the
 * built-in engine still applies its own maxChars setting on top.
 */
export const MCP_SPEECH_TEXT_MAX = 500;
/** Longest saved voice or persona name tts_speak accepts. */
export const MCP_VOICE_NAME_MAX = 80;

export const MCP_RATE_LIMITS = {
  read: 60,
  local: 20,
  live: 8,
  guarded: 4,
} as const;

export type McpToolClass = "read" | "local" | "live" | "guarded";
export type McpRateBucket = keyof typeof MCP_RATE_LIMITS;
/** A guarded category: one key of the shared category list in src/shared/mcp.ts. */
export type McpCategory = McpCategoryKey;

export const MCP_REFUSED_TOOL_NAMES = [
  "logout",
  "oauth_start",
  "token_import",
  "import_tokens",
  "google_client_save",
  "read_token_file",
  "write_token_file",
  "read_settings_secrets",
  "SetCurrentProgramScene",
  "obs_set_scene",
  "widget_install",
  "package_install",
  "bot_export",
  "bot_import",
  "streamelements_import",
] as const;

const REFUSED_NAMES = new Set<string>(MCP_REFUSED_TOOL_NAMES.map((name) => name.toLowerCase()));

const GUARDED_CATEGORY: Record<(typeof GUARDED_TOOL_NAMES)[number], McpCategory> = {
  moderate_delete: "moderation",
  moderate_timeout: "moderation",
  moderate_ban: "moderation",
  moderate_unban: "moderation",
  shield_set: "moderation",
  stream_update: "channel",
  redeem_delete: "deletes",
  command_delete: "deletes",
  timer_delete: "deletes",
  polls_graph_style: "settings",
};

const PLATFORMS = ["twitch", "youtube", "kick"] as const;
type PlatformName = (typeof PLATFORMS)[number];

export type McpCall =
  | { tool: "sound_timer_test"; id: string }
  | { tool: "tts_skip" }
  | { tool: "tts_pause" }
  | { tool: "tts_resume" }
  | { tool: "alert_skip" }
  | { tool: "alert_clear" }
  | { tool: "highlights_marker" }
  | { tool: "chat_send"; text: string; platforms: PlatformName[] }
  | { tool: "tts_speak"; text: string; name?: string }
  | { tool: "layout_show"; layoutId: string }
  | { tool: "redeem_test"; rewardId: string }
  | { tool: "action_trigger"; ruleId: string }
  | { tool: "moderate_delete"; messageId: string }
  | { tool: "moderate_timeout"; messageId: string; seconds: number }
  | { tool: "moderate_ban"; messageId: string }
  | { tool: "moderate_unban"; messageId: string }
  | { tool: "shield_set"; active: boolean }
  | { tool: "stream_update"; request: StreamEditRequest }
  | { tool: "redeem_delete"; rewardId: string }
  | { tool: "command_delete"; id: string }
  | { tool: "timer_delete"; id: string }
  | { tool: "polls_start"; draft: PollDraft }
  | { tool: "polls_end" }
  | { tool: "polls_cancel" }
  | { tool: "polls_rerun"; id: string }
  | { tool: "polls_announce"; on: boolean }
  | { tool: "polls_graph_show"; on: boolean }
  | { tool: "polls_graph_style"; style: PollGraphStyle };

/**
 * A category search as category_search accepts it. It is a read, so it is not
 * part of McpCall (the calls that change state) and is never confirmed.
 */
export interface McpCategorySearchCall {
  tool: "category_search";
  query: string;
  platform: "twitch" | "kick";
}

/**
 * An Ask reply as ask_reply validated it: the question answered and the text
 * that answers it. A reply is not planned here and is never confirmed; the
 * audit keeps it the way it keeps a write's call.
 */
export interface McpAskReplyCall {
  tool: "ask_reply";
  questionId: string;
  text: string;
}

export function toolClass(name: string): McpToolClass | "ask" | "refused" | null {
  if (REFUSED_NAMES.has(name.toLowerCase()) || name === "SetCurrentProgramScene") return "refused";
  if ((READ_TOOL_NAMES as readonly string[]).includes(name)) return "read";
  if ((LOCAL_TOOL_NAMES as readonly string[]).includes(name)) return "local";
  if ((LIVE_TOOL_NAMES as readonly string[]).includes(name)) return "live";
  if ((GUARDED_TOOL_NAMES as readonly string[]).includes(name)) return "guarded";
  if ((ASK_TOOL_NAMES as readonly string[]).includes(name)) return "ask";
  return null;
}

export function toolCategory(name: string): McpCategory | null {
  if ((GUARDED_TOOL_NAMES as readonly string[]).includes(name)) {
    return GUARDED_CATEGORY[name as (typeof GUARDED_TOOL_NAMES)[number]];
  }
  return null;
}

export function toolGranted(grants: McpGrants, name: string): boolean {
  if (toolClass(name) === "ask") return grants.ask === true;
  const category = toolCategory(name);
  if (!category) return toolClass(name) === "read" || toolClass(name) === "local" || toolClass(name) === "live";
  return categoryGranted(grants, category);
}

/**
 * Whether a tool in one guarded category may run under these grants. The
 * grant is read through the category, so every category in the shared list
 * is handled the same way.
 */
export function categoryGranted(grants: McpGrants, category: McpCategory): boolean {
  return grants[category] === true;
}

/** Read, local, and live tools, guarded tools whose category is on, and Ask tools when that grant is on. */
export function visibleToolNames(grants: McpGrants): string[] {
  return [
    ...READ_TOOL_NAMES,
    ...LOCAL_TOOL_NAMES,
    ...LIVE_TOOL_NAMES,
    ...GUARDED_TOOL_NAMES.filter((name) => categoryGranted(grants, GUARDED_CATEGORY[name])),
    ...(grants.ask === true ? ASK_TOOL_NAMES : []),
  ];
}

/**
 * Whether a guarded tool in one category skips its confirmation. Act without
 * asking covers every category, and a category's own opt-out covers that one.
 * The opt-out is read through the category, so every category in the shared
 * list is handled the same way.
 */
export function categorySkipped(optOut: McpOptOut, category: McpCategory): boolean {
  return optOut.actWithoutAsking === true || optOut[category] === true;
}

/** Live confirms unless Act without asking is on. A category opt-out covers only that category. */
export function confirmationSkipped(optOut: McpOptOut, name: string): boolean {
  const kind = toolClass(name);
  if (kind === "live") return optOut.actWithoutAsking === true;
  if (kind !== "guarded") return false;
  const category = toolCategory(name);
  return category !== null && categorySkipped(optOut, category);
}

export function rateBucket(name: string): McpRateBucket | null {
  const kind = toolClass(name);
  if (kind === "read" || kind === "local" || kind === "live" || kind === "guarded") return kind;
  return null;
}

export function planMcpCall(name: string, args: unknown): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  if (toolClass(name) === "refused") return { ok: false, refused: true, message: "That call is refused." };
  const row = asArgs(args);
  if (row === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!row) return { ok: false, refused: false, message: "That call is incomplete." };
  if (name === "action_trigger" && jsonHasUrl(args)) return { ok: false, refused: true, message: "That call is refused." };
  if (hasRefusedKey(row, name)) return { ok: false, refused: true, message: "That call is refused." };
  return planKnown(name, row);
}

/**
 * A category search: one query and, at most, the platform the UI offers. The
 * query is scrubbed and capped before the desk sees it, and a missing, empty,
 * or non-string query is refused rather than sent as a blank search. The
 * platform defaults to twitch, the service's own default; anything else is
 * refused. An extra key is refused, so a caller cannot smuggle a second
 * argument shape past the search.
 */
export function planCategorySearch(args: unknown): { ok: true; call: McpCategorySearchCall } | { ok: false; refused: boolean; message: string } {
  const row = asArgs(args);
  if (row === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!row) return { ok: false, refused: false, message: "Enter a category to search for." };
  const extra = Object.keys(row).filter((key) => key !== "query" && key !== "platform");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.query !== "string") return { ok: false, refused: false, message: "Enter a category to search for." };
  const query = scrubPublicText(row.query.trim(), MCP_CATEGORY_QUERY_MAX);
  if (!query) return { ok: false, refused: false, message: "Enter a category to search for." };
  let platform: "twitch" | "kick" = "twitch";
  if (row.platform !== undefined) {
    if (row.platform !== "twitch" && row.platform !== "kick") {
      return { ok: false, refused: false, message: "Name a platform: twitch or kick." };
    }
    platform = row.platform;
  }
  return { ok: true, call: { tool: "category_search", query, platform } };
}

/**
 * Display values resolved on the desk side for one call, from the same redacted
 * reads the read tools show. `name` is the rule name, redeem title, command or
 * timer name, or sound timer name for the tool being confirmed. `steps` is an
 * action rule's step kinds (its event kinds when it has no steps). `snippet`
 * is a moderation target message's text. A failed read resolves to no detail.
 */
export interface McpConfirmDetail {
  name?: string;
  steps?: readonly string[];
  snippet?: string;
}

/**
 * The assistant a confirm sentence names: the token's label, scrubbed, or a
 * plain stand-in when the label scrubs to nothing.
 */
export function namedAssistant(label: string): string {
  return scrubPublicText(label, 80) || "This assistant";
}

export function confirmSentence(label: string, call: McpCall, target = "", detail?: McpConfirmDetail): string {
  const who = namedAssistant(label);
  const messageId = "messageId" in call ? call.messageId : "";
  const person = target.startsWith("@") ? target : target ? target : `the author of message ${messageId}`;
  const snippet = scrubPublicText(detail?.snippet ?? "", MCP_CHAT_SUMMARY);
  const forSnippet = snippet ? ` for: "${snippet}"` : "";
  switch (call.tool) {
    case "sound_timer_test":
      return `${who} wants to test sound timer "${displayOrId(detail?.name, call.id)}".`;
    case "tts_skip":
      return `${who} wants to skip the current speech line.`;
    case "alert_skip":
      return `${who} wants to skip the alert that is playing.`;
    case "alert_clear":
      return `${who} wants to clear the alert queue.`;
    case "highlights_marker":
      return `${who} wants to mark a highlight in the recording.`;
    case "chat_send":
      // Verbatim on purpose: the planner refuses embedded URLs, the dialog
      // renders a React text node, and the confirmer must approve exactly
      // the text that will post. The label above stays scrubbed.
      return `${who} wants to post in chat: ${call.text}`;
    case "tts_speak": {
      // The planner already scrubbed the line, so the quote is exactly what
      // the speech path receives. The name is the saved voice the call chose,
      // or the user's default voice when it named none.
      const spoken = scrubPublicText(call.text, MCP_SPEECH_TEXT_MAX);
      if (!call.name) return `${who} wants to speak aloud in your default voice: "${spoken}"`;
      return `${who} wants to speak aloud in the saved voice "${displayOrId(detail?.name, call.name)}": "${spoken}"`;
    }
    case "layout_show":
      return `${who} wants to show overlay layout ${scrubPublicText(call.layoutId, 80)}.`;
    case "redeem_test":
      return `${who} wants to test channel redeem "${displayOrId(detail?.name, call.rewardId)}".`;
    case "action_trigger": {
      const name = scrubPublicText(detail?.name ?? "", 80);
      if (!name) return `${who} wants to run saved action ${scrubPublicText(call.ruleId, 80)}.`;
      const steps = (detail?.steps ?? []).map((step) => scrubPublicText(step, 40)).filter(Boolean);
      return `${who} wants to run saved action "${name}"${steps.length > 0 ? ` (steps: ${steps.join(", ")})` : ""}.`;
    }
    case "moderate_delete":
      return target
        ? `${who} wants to delete a message from ${person}${forSnippet}.`
        : `${who} wants to delete message ${call.messageId}${forSnippet}.`;
    case "moderate_timeout":
      return `${who} wants to time out ${person} for ${timeoutPhrase(call.seconds)}${forSnippet}.`;
    case "moderate_ban":
      return `${who} wants to ban ${person}${forSnippet}.`;
    case "moderate_unban":
      return `${who} wants to unban ${person}${forSnippet}.`;
    case "shield_set":
      return call.active
        ? `${who} wants to turn Shield Mode on, so chat switches to your stricter Shield rules right away.`
        : `${who} wants to turn Shield Mode off, so chat goes back to your usual rules.`;
    case "stream_update":
      return `${who} wants to ${streamUpdatePhrase(call.request)}.`;
    case "redeem_delete":
      return `${who} wants to delete channel redeem "${displayOrId(detail?.name, call.rewardId)}".`;
    case "command_delete":
      return `${who} wants to delete bot command "${displayOrId(detail?.name, call.id)}".`;
    case "timer_delete":
      return `${who} wants to delete bot timer "${displayOrId(detail?.name, call.id)}".`;
    case "polls_start":
      return `${who} wants to start a poll: "${scrubPublicText(call.draft.question, POLL_QUESTION_LIMIT)}".`;
    case "polls_end":
      return `${who} wants to end ${pollPhrase(detail?.name)}.`;
    case "polls_cancel":
      return `${who} wants to cancel ${pollPhrase(detail?.name)}.`;
    case "polls_rerun":
      return `${who} wants to run the poll "${displayOrId(detail?.name, call.id)}" again.`;
    case "polls_announce":
      return call.on
        ? `${who} wants to turn poll announcements on in chat${forPoll(detail?.name)}.`
        : `${who} wants to turn poll announcements off in chat${forPoll(detail?.name)}.`;
    case "polls_graph_show":
      return call.on
        ? `${who} wants to show the live poll graph on the overlay${forPoll(detail?.name)}.`
        : `${who} wants to hide the live poll graph${forPoll(detail?.name)}.`;
    case "polls_graph_style":
      return `${who} wants to change the poll graph style to ${pollStylePhrase(call.style)}.`;
    default:
      return `${who} wants to run a tool.`;
  }
}

/** The poll a confirm sentence names, or the current poll when the desk did not resolve one. */
function pollPhrase(name: string | undefined): string {
  const shown = scrubPublicText(name ?? "", POLL_QUESTION_LIMIT);
  return shown ? `the poll "${shown}"` : "the current poll";
}

/** A clause naming the current poll, for a setting that applies to it. Empty when the desk did not resolve one. */
function forPoll(name: string | undefined): string {
  const shown = scrubPublicText(name ?? "", POLL_QUESTION_LIMIT);
  return shown ? ` for the poll "${shown}"` : "";
}

/** The graph style in plain words: horizontal bars, vertical bars, or a pie chart. */
function pollStylePhrase(style: PollGraphStyle): string {
  if (style === "pie") return "a pie chart";
  const label = POLL_GRAPH_LABELS[style] ?? style;
  return `${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

/** The resolved display name, scrubbed, or the id it could not be resolved from. */
function displayOrId(name: string | undefined, id: string): string {
  return scrubPublicText(name ?? "", 80) || scrubPublicText(id, 80);
}

/** What a stream_update changes, composed from the call itself. Free-text values are scrubbed. */
function streamUpdatePhrase(request: StreamEditRequest): string {
  if (request.applyAll) {
    const extra = request.edits.flatMap((edit) => streamEditExtras(edit, true));
    const base = `update the stream title to "${scrubPublicText(request.title, 140)}" on all platforms`;
    return extra.length > 0 ? `${base}; ${extra.join("; ")}` : base;
  }
  if (request.edits.length === 0) return "update the stream title";
  const clauses = request.edits.map((edit) => {
    const base = `${edit.platform} title to "${scrubPublicText(edit.title, 140)}"`;
    const extras = streamEditExtras(edit);
    return extras.length > 0 ? `${base} with ${extras.join(" and ")}` : base;
  });
  return `update ${clauses.join("; ")}`;
}

/** The category and tags one edit changes, when it changes them. Edit titles are named by the caller. */
function streamEditExtras(edit: PlatformStreamDraft, withPlatform = false): string[] {
  const extras: string[] = [];
  const prefix = withPlatform ? `${edit.platform} ` : "";
  if (edit.gameId) extras.push(`${prefix}category "${scrubPublicText(edit.gameId, 64)}"`);
  if (edit.tags && edit.tags.length > 0) {
    extras.push(`${prefix}tags ${edit.tags.map((tag) => `"${scrubPublicText(tag, 25)}"`).join(", ")}`);
  }
  return extras;
}

export function timeoutPhrase(seconds: number): string {
  if (seconds % 86_400 === 0) return count(seconds / 86_400, "day");
  if (seconds % 3_600 === 0) return count(seconds / 3_600, "hour");
  if (seconds % 60 === 0) return count(seconds / 60, "minute");
  return count(seconds, "second");
}

function count(value: number, unit: string): string {
  return value === 1 ? `1 ${unit}` : `${value} ${unit}s`;
}

function planKnown(name: string, row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  if (name === "sound_timer_test") return idCall("sound_timer_test", row, "id", "That sound timer is not saved.");
  if (
    name === "tts_skip" ||
    name === "tts_pause" ||
    name === "tts_resume" ||
    name === "alert_skip" ||
    name === "alert_clear" ||
    name === "highlights_marker" ||
    name === "polls_end" ||
    name === "polls_cancel"
  ) {
    if (Object.keys(row).length > 0) return { ok: false, refused: true, message: "That call is refused." };
    return { ok: true, call: { tool: name } };
  }
  if (name === "chat_send") return planChat(row);
  if (name === "tts_speak") return planSpeak(row);
  if (name === "layout_show") return idCall("layout_show", row, "layoutId", "That layout is not saved.");
  if (name === "redeem_test") return idCall("redeem_test", row, "rewardId", "That redeem is not in the app.");
  if (name === "action_trigger") return idCall("action_trigger", row, "ruleId", "That action is not saved.");
  if (name === "moderate_delete" || name === "moderate_ban" || name === "moderate_unban") return planModerate(name, row);
  if (name === "moderate_timeout") return planTimeout(row);
  if (name === "shield_set") return planShield(row);
  if (name === "stream_update") return planStream(row);
  if (name === "redeem_delete") return idCall("redeem_delete", row, "rewardId", "That redeem is not in the app.");
  if (name === "command_delete") return idCall("command_delete", row, "id", "That command is not saved.");
  if (name === "timer_delete") return idCall("timer_delete", row, "id", "That timer is not saved.");
  if (name === "polls_start") return planPollStart(row);
  if (name === "polls_rerun") return idCall("polls_rerun", row, "id", "That poll is not in the recent list.");
  if (name === "polls_announce" || name === "polls_graph_show") return planPollToggle(name, row);
  if (name === "polls_graph_style") return planPollGraphStyle(row);
  return { ok: false, refused: false, message: "That tool is not available." };
}

function idCall(
  tool: "sound_timer_test" | "layout_show" | "redeem_test" | "action_trigger" | "redeem_delete" | "command_delete" | "timer_delete" | "polls_rerun",
  row: Record<string, unknown>,
  key: string,
  missing: string,
): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((item) => item !== key);
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const id = safeId(row[key]);
  if (id === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!id) return { ok: false, refused: false, message: missing };
  if (tool === "sound_timer_test") return { ok: true, call: { tool, id } };
  if (tool === "layout_show") return { ok: true, call: { tool, layoutId: id } };
  if (tool === "redeem_test" || tool === "redeem_delete") return { ok: true, call: { tool, rewardId: id } };
  if (tool === "action_trigger") return { ok: true, call: { tool, ruleId: id } };
  return { ok: true, call: { tool, id } };
}

function planChat(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "text" && key !== "platforms");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.text !== "string") return { ok: false, refused: false, message: "Chat text is required." };
  const text = row.text.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!text || text.length > 500) return { ok: false, refused: false, message: "Chat text is required." };
  if (isUrl(text) || isPath(text) || containsUrl(text)) return { ok: false, refused: true, message: "That call is refused." };
  if (!Array.isArray(row.platforms) || row.platforms.length < 1 || row.platforms.length > 3) {
    return { ok: false, refused: false, message: "Name a platform: twitch, youtube, or kick." };
  }
  const platforms: PlatformName[] = [];
  for (const item of row.platforms) {
    if (item !== "twitch" && item !== "youtube" && item !== "kick") {
      return { ok: false, refused: false, message: "Name a platform: twitch, youtube, or kick." };
    }
    if (!platforms.includes(item)) platforms.push(item);
  }
  return { ok: true, call: { tool: "chat_send", text, platforms } };
}

/**
 * A spoken line: text (required) and an optional saved voice or persona name.
 * The text gets chat_send's discipline. It is scrubbed before it is accepted,
 * so the accepted call, the confirm sentence, and the inject seam all carry
 * the same line and nothing reaches the speech path unscrubbed. The name is
 * only shape-checked here; whether it names a saved voice is the desk's read.
 */
function planSpeak(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "text" && key !== "name");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.text !== "string") return { ok: false, refused: false, message: "Speech text is required." };
  const raw = row.text.trim();
  if (!raw || raw.length > MCP_SPEECH_TEXT_MAX) return { ok: false, refused: false, message: "Speech text is required." };
  if (isUrl(raw) || isPath(raw) || containsPath(raw) || containsUrl(raw) || redact(raw) !== raw) {
    return { ok: false, refused: true, message: "That call is refused." };
  }
  const spoken = scrubPublicText(raw, MCP_SPEECH_TEXT_MAX);
  if (!spoken) return { ok: false, refused: false, message: "Speech text is required." };
  if (row.name === undefined) return { ok: true, call: { tool: "tts_speak", text: spoken } };
  const name = voiceName(row.name);
  if (name === null) return { ok: false, refused: true, message: "That call is refused." };
  return { ok: true, call: { tool: "tts_speak", text: spoken, name } };
}

/** A saved voice or persona name, or null for a shape the speech path must never receive. */
function voiceName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MCP_VOICE_NAME_MAX) return null;
  if (isUrl(trimmed) || isPath(trimmed) || containsUrl(trimmed) || redact(trimmed) !== trimmed) return null;
  // A name a public scrub would rewrite (control characters, an email, a path)
  // is not a name the saved list can hold.
  const name = scrubPublicText(trimmed, MCP_VOICE_NAME_MAX);
  return name === trimmed ? name : null;
}

function planModerate(
  tool: "moderate_delete" | "moderate_ban" | "moderate_unban",
  row: Record<string, unknown>,
): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "messageId");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const messageId = messageIdOf(row.messageId);
  if (messageId === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!messageId) return { ok: false, refused: false, message: "Choose a chat message first." };
  return { ok: true, call: { tool, messageId } };
}

function planTimeout(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "messageId" && key !== "seconds");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const messageId = messageIdOf(row.messageId);
  if (messageId === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!messageId) return { ok: false, refused: false, message: "Choose a chat message first." };
  const seconds = typeof row.seconds === "number" ? row.seconds : Number.NaN;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > TIMEOUT_LIMIT_SECONDS) {
    return { ok: false, refused: false, message: "Enter a timeout from 1 second to 14 days." };
  }
  return { ok: true, call: { tool: "moderate_timeout", messageId, seconds } };
}

/**
 * Shield Mode takes exactly one boolean. A missing key, a non-boolean, or any
 * extra key is refused rather than read as "off": the call is a state change,
 * so its shape is never guessed.
 */
function planShield(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "active");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.active !== "boolean") return { ok: false, refused: true, message: "That call is refused." };
  return { ok: true, call: { tool: "shield_set", active: row.active } };
}

/**
 * The poll creation draft the Polls page sends: a question, two to eight
 * options, and a duration in seconds. The bounds are the polls service's own
 * (`readDraft`), checked here so nothing outside them reaches it. Free text
 * gets chat_send's URL and path refusal and is scrubbed before it is accepted,
 * so the confirm sentence, the audit, and the service all carry the same text.
 */
function planPollStart(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "question" && key !== "options" && key !== "durationSec");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.question !== "string") return { ok: false, refused: false, message: "Enter a question." };
  const question = pollText(row.question, POLL_QUESTION_LIMIT);
  if (!question.ok && question.reason === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!question.ok && question.reason === "too-long") return { ok: false, refused: false, message: `A poll question can be up to ${POLL_QUESTION_LIMIT} characters.` };
  if (!question.ok) return { ok: false, refused: false, message: "Enter a question." };
  if (!Array.isArray(row.options)) return { ok: false, refused: false, message: "Add at least two options." };
  if (row.options.length > POLL_MAX_OPTIONS) return { ok: false, refused: false, message: `A poll can have up to ${POLL_MAX_OPTIONS} options.` };
  if (row.options.length < POLL_MIN_OPTIONS) return { ok: false, refused: false, message: "Add at least two options." };
  const options: string[] = [];
  for (const item of row.options) {
    if (typeof item !== "string") return { ok: false, refused: false, message: "Fill in every option." };
    const option = pollText(item, POLL_OPTION_LIMIT);
    if (!option.ok && option.reason === "refused") return { ok: false, refused: true, message: "That call is refused." };
    if (!option.ok && option.reason === "too-long") return { ok: false, refused: false, message: `A poll option can be up to ${POLL_OPTION_LIMIT} characters.` };
    if (!option.ok) return { ok: false, refused: false, message: "Fill in every option." };
    options.push(option.text);
  }
  const duration = typeof row.durationSec === "number" && Number.isFinite(row.durationSec) ? row.durationSec : null;
  if (duration === null || duration < POLL_DURATION_MIN_SEC || duration > POLL_DURATION_MAX_SEC) {
    return { ok: false, refused: false, message: "Choose a time from 5 seconds to 60 minutes." };
  }
  return { ok: true, call: { tool: "polls_start", draft: { question: question.text, options, durationSec: Math.round(duration) } } };
}

/** One poll text field: the scrubbed text, or why it cannot be used. */
type PollText = { ok: true; text: string } | { ok: false; reason: "refused" | "too-long" | "empty" };

/**
 * One free-text poll field, scrubbed and capped the way the poll form caps it.
 * "refused" is a URL or path, "too-long" is past the field's own limit, and
 * "empty" is text that scrubs to nothing.
 */
function pollText(value: string, max: number): PollText {
  const raw = stripControl(value).trim();
  if (!raw) return { ok: false, reason: "empty" };
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return { ok: false, reason: "refused" };
  if (raw.length > max) return { ok: false, reason: "too-long" };
  const text = scrubPublicText(raw, max);
  return text ? { ok: true, text } : { ok: false, reason: "empty" };
}

/** The text without control characters, the way the poll service's own cleanText strips them. */
function stripControl(value: string): string {
  let text = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) continue;
    text += char;
  }
  return text;
}

/** The announce and graph switches take exactly one boolean, never a guessed state. */
function planPollToggle(
  tool: "polls_announce" | "polls_graph_show",
  row: Record<string, unknown>,
): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "on");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.on !== "boolean") return { ok: false, refused: true, message: "That call is refused." };
  return { ok: true, call: { tool, on: row.on } };
}

/**
 * The graph style takes one of the three styles the Poll widget offers. The
 * style path the renderer uses normalizes anything else to horizontal bars;
 * the planner refuses it instead, so a saved style is always one it named.
 */
function planPollGraphStyle(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "style");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const style = row.style;
  if (typeof style !== "string" || !(POLL_GRAPH_STYLES as readonly string[]).includes(style)) {
    return { ok: false, refused: true, message: "That call is refused." };
  }
  return { ok: true, call: { tool: "polls_graph_style", style: style as PollGraphStyle } };
}

function planStream(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "applyAll" && key !== "title" && key !== "edits");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const applyAll = row.applyAll === true;
  const title = typeof row.title === "string" ? cleanLine(row.title, 140) : "";
  if (title === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!Array.isArray(row.edits)) return { ok: false, refused: false, message: "That stream update is incomplete." };
  if (row.edits.length > 3) return { ok: false, refused: false, message: "That stream update is incomplete." };
  const edits: PlatformStreamDraft[] = [];
  for (const item of row.edits) {
    const edit = asArgs(item);
    if (edit === "refused" || !edit) return { ok: false, refused: edit === "refused", message: edit === "refused" ? "That call is refused." : "That stream update is incomplete." };
    const draft = streamDraft(edit);
    if (draft === "refused") return { ok: false, refused: true, message: "That call is refused." };
    if (!draft) return { ok: false, refused: false, message: "That stream update is incomplete." };
    edits.push(draft);
  }
  if (applyAll && !title) return { ok: false, refused: false, message: "A title is required." };
  return { ok: true, call: { tool: "stream_update", request: { applyAll, title, edits } } };
}

function streamDraft(row: Record<string, unknown>): PlatformStreamDraft | "refused" | null {
  const extra = Object.keys(row).filter((key) => key !== "platform" && key !== "title" && key !== "gameId" && key !== "tags");
  if (extra.length > 0) return "refused";
  const platform = row.platform;
  if (platform !== "twitch" && platform !== "youtube" && platform !== "kick") return null;
  const title = typeof row.title === "string" ? cleanLine(row.title, 140) : "";
  if (title === "refused") return "refused";
  if (!title) return null;
  const draft: PlatformStreamDraft = { platform, title };
  if (row.gameId !== undefined) {
    const gameId = typeof row.gameId === "string" ? row.gameId.trim() : "";
    if (!gameId || gameId.length > 64 || isUrl(gameId) || isPath(gameId) || containsUrl(gameId)) return gameId ? "refused" : null;
    draft.gameId = gameId;
  }
  if (row.tags !== undefined) {
    if (!Array.isArray(row.tags) || row.tags.length > 10) return "refused";
    const tags: string[] = [];
    for (const tag of row.tags) {
      if (typeof tag !== "string") return "refused";
      const cleaned = cleanLine(tag, 25);
      if (cleaned === "refused" || !cleaned) return cleaned === "refused" ? "refused" : null;
      tags.push(cleaned);
    }
    draft.tags = tags;
  }
  return draft;
}

function asArgs(args: unknown): Record<string, unknown> | "refused" | null {
  if (args === undefined || args === null) return {};
  if (typeof args === "string") return jsonHasUrl(args) || isPath(args) ? "refused" : null;
  if (typeof args !== "object" || Array.isArray(args)) return "refused";
  return args as Record<string, unknown>;
}

const REFUSED_KEYS = new Set(["steps", "rule", "url", "path", "file", "filePath", "secret", "token", "authorization"]);

function hasRefusedKey(row: Record<string, unknown>, name: string): boolean {
  for (const [key, value] of Object.entries(row)) {
    if (REFUSED_KEYS.has(key)) return true;
    if (typeof value === "string" && name !== "chat_send" && (isUrl(value) || isPath(value))) return true;
    if (typeof value === "string" && name === "chat_send" && key !== "text" && (isUrl(value) || isPath(value))) return true;
  }
  return false;
}

function safeId(value: unknown): string | "refused" | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (!id) return null;
  if (isUrl(id) || isPath(id) || id.includes("://")) return "refused";
  if (id.length > 80 || /[\s/\\]/.test(id) || id.includes("..")) return "refused";
  return id;
}

function messageIdOf(value: unknown): string | "refused" | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (!id) return null;
  if (isUrl(id) || isPath(id) || id.includes("://") || /[\s/\\]/.test(id)) return "refused";
  if (id.length > 200) return null;
  return id;
}

function cleanLine(value: string, max: number): string | "refused" {
  const text = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!text) return "";
  if (isUrl(text) || isPath(text) || containsUrl(text)) return "refused";
  return [...text].slice(0, max).join("");
}

function jsonHasUrl(value: unknown): boolean {
  return /https?:\/\//i.test(JSON.stringify(value) ?? "");
}

/** An http(s) URL anywhere in the string, not only at its start. Applied to the string itself. */
function containsUrl(value: string): boolean {
  return /https?:\/\//i.test(value);
}

/**
 * A filesystem path anywhere in the string, not only at its start. A spoken
 * line refuses these outright rather than scrubbing a path out of the middle
 * of a sentence and speaking the remainder.
 */
function containsPath(value: string): boolean {
  return /(?:^|\s)(?:\/(?=[\w.@+-])|~\/|\.\.\/|[A-Za-z]:[\\/])/.test(value);
}

function isUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

function isPath(value: string): boolean {
  const text = value.trim();
  return /^(?:\/|~\/|\.\.\/|[A-Za-z]:[\\/])/.test(text) || text.includes("\\");
}
