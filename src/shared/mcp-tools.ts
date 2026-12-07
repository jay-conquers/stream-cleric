/**
 * Read-tool names and the redaction rules.
 * Tests can inspect this list without opening a window or a socket.
 */

import { scrubPublicText } from "./event-frame";
import { isLiveValueKey, type LiveValueKey } from "./live-snapshot";
import { MCP_RECENT_CAP, type McpStatus, type McpStatusPlatform } from "./mcp";

export const READ_TOOL_NAMES = [
  "status_read",
  "live_values_read",
  "events_recent",
  "chat_recent",
  "layouts_list",
  "actions_list",
  "redeems_list",
  "sound_timers_list",
  "tts_status",
  "bot_state_read",
  "audit_recent",
] as const;

export const LOCAL_TOOL_NAMES = ["sound_timer_test", "tts_skip", "alert_skip", "alert_clear"] as const;

export const LIVE_TOOL_NAMES = ["chat_send", "layout_show", "redeem_test", "action_trigger"] as const;

export const GUARDED_TOOL_NAMES = [
  "moderate_delete",
  "moderate_timeout",
  "moderate_ban",
  "moderate_unban",
  "stream_update",
  "redeem_delete",
  "command_delete",
  "timer_delete",
] as const;

export const ASK_TOOL_NAMES = ["ask_pending", "ask_reply"] as const;

export type ReadToolName = (typeof READ_TOOL_NAMES)[number];

export interface McpResourceSpec {
  name: string;
  uri: string;
  tool: ReadToolName;
}

export const MCP_RESOURCES: readonly McpResourceSpec[] = [
  { name: "status", uri: "streamcleric://status", tool: "status_read" },
  { name: "live", uri: "streamcleric://live", tool: "live_values_read" },
  { name: "events-recent", uri: "streamcleric://events/recent", tool: "events_recent" },
  { name: "chat-recent", uri: "streamcleric://chat/recent", tool: "chat_recent" },
  { name: "layouts", uri: "streamcleric://layouts", tool: "layouts_list" },
  { name: "actions", uri: "streamcleric://actions", tool: "actions_list" },
  { name: "redeems", uri: "streamcleric://redeems", tool: "redeems_list" },
  { name: "sound-timers", uri: "streamcleric://sound-timers", tool: "sound_timers_list" },
  { name: "tts", uri: "streamcleric://tts", tool: "tts_status" },
  { name: "bot", uri: "streamcleric://bot", tool: "bot_state_read" },
];

const READ_DESCRIPTIONS: Record<ReadToolName, string> = {
  status_read: "Logged-in platforms, live flags, whether OBS is connected, and whether the bot is in-process or remote.",
  live_values_read: "The scrubbed live-value map. Absent keys stay absent.",
  events_recent: "Newest scrubbed stream-event and alert frames, capped at 50.",
  chat_recent: "Newest chat lines the desk shows, capped at 50. Desk-only lines are omitted.",
  layouts_list: "Saved overlay layouts, which one is showing, and which OBS scene names map to which layout.",
  actions_list: "Saved action rules: id, name, enabled, event kinds, and step kinds. No URLs, paths, or chat text.",
  redeems_list: "Channel point rewards: id, title, cost, enabled, and whether a mapping exists. No media path.",
  sound_timers_list: "Sound timers: id, name, enabled, and interval. No file path.",
  tts_status: "Speech mode, whether it is paused, and the queue length. No audio and no spoken text.",
  bot_state_read: "Command and timer names, enabled flags, and cooldowns. No keys, hooks, or token files.",
  audit_recent: "Recent MCP write entries, already redacted. Reads are not listed.",
};

export function readToolDescription(name: ReadToolName): string {
  return READ_DESCRIPTIONS[name];
}

export interface McpChatLine {
  id: string;
  platform: string;
  displayName: string;
  text: string;
  timestamp: number;
}

export interface McpLayoutRow {
  id: string;
  name: string;
  showing: boolean;
}

export interface McpSceneRow {
  sceneName: string;
  layoutId: string;
}

export interface McpLayouts {
  showingId: string | null;
  layouts: McpLayoutRow[];
  scenes: McpSceneRow[];
}

export interface McpActionRow {
  id: string;
  name: string;
  enabled: boolean;
  kinds: string[];
  steps: string[];
}

export interface McpRedeemRow {
  id: string;
  title: string;
  cost: number;
  enabled: boolean;
  mapped: boolean;
}

export interface McpSoundTimerRow {
  id: string;
  name: string;
  enabled: boolean;
  intervalMs: number;
}

export interface McpTtsStatus {
  mode: "builtin" | "external";
  paused: boolean;
  queueLength: number;
}

export interface McpBotCommandRow {
  name: string;
  enabled: boolean;
  cooldownSec: number;
  userCooldownSec: number;
}

export interface McpBotTimerRow {
  name: string;
  enabled: boolean;
  intervalSec: number;
}

export interface McpBotState {
  commands: McpBotCommandRow[];
  timers: McpBotTimerRow[];
}

export function redactStatus(input: unknown): McpStatus {
  const row = asRecord(input);
  const platforms = asRecord(row?.platforms);
  return {
    platforms: {
      twitch: platformOf(platforms?.twitch),
      youtube: platformOf(platforms?.youtube),
      kick: platformOf(platforms?.kick),
    },
    obs: { connected: asRecord(row?.obs)?.connected === true },
    bot: { placement: asRecord(row?.bot)?.placement === "remote" ? "remote" : "in-process" },
  };
}

export function redactLiveValues(input: unknown): Partial<Record<LiveValueKey, string>> {
  const row = asRecord(input);
  if (!row) return {};
  const out: Partial<Record<LiveValueKey, string>> = {};
  for (const [key, value] of Object.entries(row)) {
    if (!isLiveValueKey(key) || typeof value !== "string") continue;
    out[key] = scrubPublicText(value, 500);
  }
  return out;
}

/** Chronological frames in, newest first, capped. The frames are already the public ones. */
export function redactEvents(input: unknown): unknown[] {
  const frames = Array.isArray(input) ? input : [];
  return frames.slice(-MCP_RECENT_CAP).reverse();
}

export function redactChat(input: unknown): McpChatLine[] {
  const rows = Array.isArray(input) ? input : [];
  const kept: McpChatLine[] = [];
  for (const item of rows) {
    const row = asRecord(item);
    if (!row || row.deskOnly === true) continue;
    kept.push({
      id: text(row.id, 180),
      platform: text(row.platform, 20),
      displayName: scrubPublicText(text(row.displayName, 80), 80),
      text: scrubPublicText(text(row.plainText ?? row.text, 500), 500),
      timestamp: numberOf(row.timestamp),
    });
  }
  return kept.slice(-MCP_RECENT_CAP).reverse();
}

export function redactLayouts(input: unknown): McpLayouts {
  const file = layoutFile(input);
  const activeId = text(file?.activeId, 80);
  const layouts = arrayOf(file?.layouts).flatMap((item) => {
    const row = asRecord(item);
    if (!row) return [];
    const id = text(row.id, 80);
    if (!id) return [];
    return [{ id, name: scrubPublicText(text(row.name, 80), 80), showing: id === activeId }];
  });
  const scenes = arrayOf(asRecord(file?.scenes)?.map).flatMap((item) => {
    const row = asRecord(item);
    if (!row) return [];
    const sceneName = scrubPublicText(text(row.sceneName, 80), 80);
    const layoutId = text(row.layoutId, 80);
    if (!sceneName || !layoutId) return [];
    return [{ sceneName, layoutId }];
  });
  return { showingId: activeId || null, layouts, scenes };
}

export function redactActions(input: unknown): McpActionRow[] {
  return arrayOf(asRecord(input)?.rules).flatMap((item) => {
    const row = asRecord(item);
    if (!row) return [];
    const id = text(row.id, 80);
    if (!id) return [];
    const steps = arrayOf(row.steps).flatMap((step) => {
      const kind = text(asRecord(step)?.type, 40);
      return kind ? [kind] : [];
    });
    return [{
      id,
      name: scrubPublicText(text(row.name, 80), 80),
      enabled: row.enabled === true,
      kinds: arrayOf(row.kinds).flatMap((kind) => {
        const name = text(kind, 40);
        return name ? [name] : [];
      }),
      steps,
    }];
  });
}

export function redactRedeems(input: unknown): McpRedeemRow[] {
  return arrayOf(input).flatMap((item) => {
    const row = asRecord(item);
    if (!row) return [];
    const id = text(row.id, 80);
    if (!id) return [];
    const mapping = asRecord(row.mapping);
    const action = text(mapping?.action, 20);
    return [{
      id,
      title: scrubPublicText(text(row.title, 80), 80),
      cost: numberOf(row.cost),
      enabled: row.enabledOnTwitch === true || row.enabled === true,
      mapped: action !== "" && action !== "none",
    }];
  });
}

export function redactSoundTimers(input: unknown): McpSoundTimerRow[] {
  return arrayOf(input).flatMap((item) => {
    const row = asRecord(item);
    if (!row) return [];
    const id = text(row.id, 80);
    if (!id) return [];
    const interval = numberOf(row.intervalMs ?? row.delayMs);
    return [{
      id,
      name: scrubPublicText(text(row.name, 80), 80),
      enabled: row.enabled === true,
      intervalMs: interval,
    }];
  });
}

export function redactTts(input: unknown): McpTtsStatus {
  const row = asRecord(input);
  const state = asRecord(row?.state);
  const mode = row?.mode === "external" ? "external" : "builtin";
  const paused = row?.paused === true || state?.paused === true;
  let queueLength = numberOf(row?.queueLength);
  if (row?.queueLength === undefined && state) {
    const queue = Array.isArray(state.queue) ? state.queue.length : 0;
    const pending = Array.isArray(state.pending) ? state.pending.length : 0;
    queueLength = queue + pending + (state.current ? 1 : 0);
  }
  return { mode, paused, queueLength };
}

export function redactBot(input: unknown): McpBotState {
  const row = asRecord(input);
  const commands = arrayOf(row?.commands).flatMap((item) => {
    const command = asRecord(item);
    if (!command) return [];
    const name = scrubPublicText(text(command.name, 80), 80);
    if (!name) return [];
    return [{
      name,
      enabled: command.enabled === true,
      cooldownSec: numberOf(command.cooldownSec),
      userCooldownSec: numberOf(command.userCooldownSec),
    }];
  });
  const timers = arrayOf(row?.timers).flatMap((item) => {
    const timer = asRecord(item);
    if (!timer) return [];
    const name = scrubPublicText(text(timer.name, 80), 80);
    if (!name) return [];
    return [{ name, enabled: timer.enabled === true, intervalSec: numberOf(timer.intervalSec) }];
  });
  return { commands, timers };
}

function platformOf(input: unknown): McpStatusPlatform {
  const row = asRecord(input);
  const login = row?.login;
  return {
    enabled: row?.enabled === true,
    loggedIn: row?.loggedIn === true,
    login: typeof login === "string" && login ? scrubPublicText(login, 40) : null,
    live: row?.live === true,
  };
}

function layoutFile(input: unknown): Record<string, unknown> | null {
  const row = asRecord(input);
  if (!row) return null;
  if (row.status === "missing" || row.status === "refused") return null;
  if (row.status === "ready") return asRecord(row.file);
  return row;
}

function asRecord(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  return input as Record<string, unknown>;
}

function arrayOf(input: unknown): unknown[] {
  return Array.isArray(input) ? input : [];
}

function text(input: unknown, max: number): string {
  if (typeof input !== "string") return "";
  return [...input.replace(/[\u0000-\u001f\u007f]/g, "")].slice(0, max).join("");
}

function numberOf(input: unknown): number {
  const value = typeof input === "number" ? input : Number(input);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}
