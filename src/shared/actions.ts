/**
 * Action rules, matching, cooldowns, and the queue policy.
 * The desk runner is the only runtime caller. It posts chat through the bot.
 */

import { brand, readBrandEnvFlag } from "./brand";
import { checkHookUrl } from "./hook-url";
import { sanitizeOutputDeviceId } from "./audio-output";
import { alertClipKind } from "./alert-media";
import { isSafeSoundPath } from "./chat-alert";
import { normalizePlacement, type VideoPlacement } from "./redeems";
import { jsonObject } from "./record";
import { sanitizeEventText, STREAM_EVENT_KINDS, type StreamEvent, type StreamEventKind } from "./stream-event";

export const ACTIONS_VERSION = 1;
export const ACTIONS_NEWER_MESSAGE = `This actions file was written by a newer ${brand.displayName}.`;

/** v1 has no runnable feature names. The normalizer keeps the step and the planner skips it. */
export const FEATURE_ALLOWLIST: readonly string[] = [];

const RULE_CAP = 30;
const STEP_CAP = 5;
const NAME_MAX = 80;
const TEMPLATE_MAX = 450;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const ECHO_MS = 120_000;
const STEP_LIMIT_MAX = 120;
const CHAT_LIMIT_MAX = 20;
const QUEUE_CAP_MAX = 100;

const CHAT_PLATFORMS = ["twitch", "youtube", "kick"] as const;
const PLATFORMS = ["twitch", "youtube", "kick", "donation"] as const;
const PROVIDERS = ["kofi", "fourthwall", "streamelements", "streamlabs"] as const;
const PLACEHOLDERS = ["user", "login", "amount", "currency", "text", "count", "platform", "kind"] as const;
export const ACTION_WEBHOOK_METHODS = ["GET", "POST", "PUT", "PATCH"] as const;
export type ActionWebhookMethod = (typeof ACTION_WEBHOOK_METHODS)[number];
export const ACTION_WEBHOOK_BODY_MAX = 2_000;

export type ChatPlatform = (typeof CHAT_PLATFORMS)[number];
export type ActionProvider = (typeof PROVIDERS)[number];

export interface ActionLimits {
  stepsPerMinute: number;
  chatPerMinute: number;
  queueCap: number;
}

export interface ActionSound {
  volume: number;
  outputDeviceId: string;
}

export interface ActionChatStep {
  id: string;
  type: "chat";
  text: string;
  platforms: ChatPlatform[];
}

export interface ActionSoundStep {
  id: string;
  type: "sound";
  path: string;
  volume: number | null;
}

export interface ActionAlertStep {
  id: string;
  type: "alert";
  title: string;
  durationMs: number;
  /** Empty means text only. A local audio, image, or video file otherwise. */
  path: string;
  volume: number | null;
  placement?: VideoPlacement;
}

export interface ActionWebhookStep {
  id: string;
  type: "webhook";
  url: string;
  method: ActionWebhookMethod;
  /** Empty sends the event fields. GET never sends a body. */
  body: string;
}

export interface ActionTtsStep {
  id: string;
  type: "tts";
  /** Spoken line. `{text}` is the viewer's redeem text. */
  text: string;
}

export interface ActionFeatureStep {
  id: string;
  type: "feature";
  feature: string;
}

/** Kept so a hand-edited future step is not deleted. The planner does not run it. */
export interface ActionPreservedStep {
  id: string;
  type: string;
  preserved: true;
}

export type ActionStep =
  | ActionChatStep
  | ActionSoundStep
  | ActionAlertStep
  | ActionWebhookStep
  | ActionTtsStep
  | ActionFeatureStep
  | ActionPreservedStep;

export interface ActionRule {
  id: string;
  name: string;
  enabled: boolean;
  kinds: StreamEventKind[];
  platforms: Array<(typeof PLATFORMS)[number]>;
  providers: ActionProvider[];
  command: string;
  rewardTitle: string;
  minMinor: number | null;
  currency: string;
  cooldownMs: number;
  userCooldownMs: number;
  allowTest: boolean;
  steps: ActionStep[];
}

export interface ActionsFile {
  version: typeof ACTIONS_VERSION;
  enabled: boolean;
  sound: ActionSound;
  limits: ActionLimits;
  rules: ActionRule[];
}

export type ActionsRead =
  | { status: "ready"; config: ActionsFile; rewrite: false }
  | { status: "refused"; message: string; rewrite: false };

export function defaultActions(): ActionsFile {
  return {
    version: ACTIONS_VERSION,
    enabled: false,
    sound: { volume: 0.7, outputDeviceId: "" },
    limits: { stepsPerMinute: 60, chatPerMinute: 8, queueCap: 20 },
    rules: [],
  };
}

export function featureAllowed(name: string): boolean {
  return FEATURE_ALLOWLIST.includes(name);
}

/** Copy a lower version forward. v1 has no field renames. The loader still does not write the file. */
export function migrateActions(value: unknown, from: number, to: number): unknown {
  if (from >= to || !value || typeof value !== "object" || Array.isArray(value)) return value;
  return { ...(value as Record<string, unknown>), version: to };
}

/**
 * Read a config value into memory.
 * A newer or non-integer version is refused. The input object is not modified, and nothing is written.
 */
export function normalizeActions(value: unknown): ActionsRead {
  if (value == null || value === "") return { status: "ready", config: defaultActions(), rewrite: false };
  const row = asRecord(value);
  if (!row) return { status: "ready", config: defaultActions(), rewrite: false };
  if (!("version" in row)) return { status: "ready", config: normalizeVersion1({ ...row, version: ACTIONS_VERSION }), rewrite: false };
  if (typeof row.version !== "number" || !Number.isInteger(row.version)) {
    return { status: "refused", message: ACTIONS_NEWER_MESSAGE, rewrite: false };
  }
  if (row.version > ACTIONS_VERSION) return { status: "refused", message: ACTIONS_NEWER_MESSAGE, rewrite: false };
  const migrated = row.version < ACTIONS_VERSION ? migrateActions(row, row.version, ACTIONS_VERSION) : row;
  return { status: "ready", config: normalizeVersion1(asRecord(migrated) ?? {}), rewrite: false };
}

function normalizeVersion1(row: Record<string, unknown>): ActionsFile {
  const sound = asRecord(row.sound) ?? {};
  const limits = asRecord(row.limits) ?? {};
  const volume = typeof sound.volume === "number" && Number.isFinite(sound.volume) ? sound.volume : 0.7;
  const rules = Array.isArray(row.rules) ? row.rules : [];
  return {
    version: ACTIONS_VERSION,
    enabled: row.enabled === true,
    sound: {
      volume: clamp(volume, 0, 1),
      outputDeviceId: sanitizeOutputDeviceId(typeof sound.outputDeviceId === "string" ? sound.outputDeviceId : ""),
    },
    limits: {
      stepsPerMinute: clampInt(limits.stepsPerMinute, 1, STEP_LIMIT_MAX, 60),
      chatPerMinute: clampInt(limits.chatPerMinute, 1, CHAT_LIMIT_MAX, 8),
      queueCap: clampInt(limits.queueCap, 1, QUEUE_CAP_MAX, 20),
    },
    rules: rules.map(normalizeRule).filter((rule): rule is ActionRule => rule !== null).slice(0, RULE_CAP),
  };
}

function normalizeRule(value: unknown): ActionRule | null {
  const row = asRecord(value);
  if (!row) return null;
  const name = sanitizeEventText(row.name, NAME_MAX);
  const id = slug(typeof row.id === "string" ? row.id : name);
  if (!id) return null;
  const kinds = arrayOf(row.kinds).filter((kind): kind is StreamEventKind => STREAM_EVENT_KINDS.includes(kind as StreamEventKind));
  const minMinor = typeof row.minMinor === "number" && Number.isInteger(row.minMinor) && row.minMinor >= 0 ? row.minMinor : null;
  const currency = typeof row.currency === "string" ? row.currency.trim().toUpperCase() : "";
  const currencyOk = /^[A-Z]{3,8}$/.test(currency);
  return {
    id,
    name: name || id,
    enabled: row.enabled === true,
    kinds,
    platforms: arrayOf(row.platforms).filter((item): item is (typeof PLATFORMS)[number] => PLATFORMS.includes(item as (typeof PLATFORMS)[number])),
    providers: arrayOf(row.providers).filter((item): item is ActionProvider => PROVIDERS.includes(item as ActionProvider)),
    command: commandName(row.command),
    rewardTitle: sanitizeEventText(row.rewardTitle, NAME_MAX),
    minMinor: minMinor !== null && currencyOk ? minMinor : null,
    currency: minMinor !== null && currencyOk ? currency : "",
    cooldownMs: clampInt(row.cooldownMs, 0, DAY_MS, 0),
    userCooldownMs: clampInt(row.userCooldownMs, 0, DAY_MS, 0),
    allowTest: row.allowTest === true,
    steps: (Array.isArray(row.steps) ? row.steps : []).map(normalizeStep).filter((step): step is ActionStep => step !== null).slice(0, STEP_CAP),
  };
}

function normalizeStep(value: unknown): ActionStep | null {
  const row = asRecord(value);
  if (!row || typeof row.type !== "string") return null;
  const id = slug(typeof row.id === "string" ? row.id : row.type);
  if (!id) return null;
  if (row.type === "chat") {
    return {
      id,
      type: "chat",
      text: sanitizeEventText(row.text, TEMPLATE_MAX),
      platforms: arrayOf(row.platforms).filter((item): item is ChatPlatform => CHAT_PLATFORMS.includes(item as ChatPlatform)),
    };
  }
  if (row.type === "sound") {
    const volume = typeof row.volume === "number" && Number.isFinite(row.volume) ? clamp(row.volume, 0, 1) : null;
    return { id, type: "sound", path: sanitizeEventText(row.path, 500), volume };
  }
  if (row.type === "alert") {
    const rawPath = typeof row.path === "string" ? row.path.trim() : "";
    const path = alertClipKind(rawPath) ? rawPath : "";
    const volume = typeof row.volume === "number" && Number.isFinite(row.volume) ? clamp(row.volume, 0, 1) : null;
    return {
      id,
      type: "alert",
      title: sanitizeEventText(row.title, TEMPLATE_MAX),
      durationMs: clampInt(row.durationMs, 1_000, 30_000, 5_000),
      path,
      volume,
      placement: alertClipKind(path) === "video" ? normalizePlacement(row.placement) : undefined,
    };
  }
  if (row.type === "webhook") {
    const method = ACTION_WEBHOOK_METHODS.includes(row.method as ActionWebhookMethod) ? (row.method as ActionWebhookMethod) : "POST";
    return {
      id,
      type: "webhook",
      url: sanitizeEventText(row.url, 300),
      method,
      body: typeof row.body === "string" ? [...row.body].slice(0, ACTION_WEBHOOK_BODY_MAX).join("") : "",
    };
  }
  if (row.type === "tts") {
    return { id, type: "tts", text: sanitizeEventText(row.text, TEMPLATE_MAX) || "{text}" };
  }
  if (row.type === "feature") {
    return { id, type: "feature", feature: sanitizeEventText(row.feature, NAME_MAX) };
  }
  return { id, type: sanitizeEventText(row.type, NAME_MAX), preserved: true };
}

export type ChatInterpolation = { ok: true; text: string } | { ok: false; reason: "empty" | "refused" };

/** Insert the fixed placeholders once. Viewer text is not scanned again. */
export function interpolateActionChat(template: string, event: StreamEvent): ChatInterpolation {
  const text = sanitizeEventText(expandPlaceholders(template, placeholderValues(event)), TEMPLATE_MAX).trim();
  if (!text) return { ok: false, reason: "empty" };
  const first = [...text][0];
  if (first === "!" || first === "/" || first === ".") return { ok: false, reason: "refused" };
  return { ok: true, text };
}

/** Expand the fixed placeholders. Unknown braces stay as written. An empty template stays empty. */
export function fillActionPlaceholders(template: string, event: StreamEvent): string {
  return expandPlaceholders(template, placeholderValues(event), ACTION_WEBHOOK_BODY_MAX);
}

function expandPlaceholders(
  template: string,
  values: Record<(typeof PLACEHOLDERS)[number], string>,
  maxCodePoints?: number,
): string {
  let out = "";
  for (let i = 0; i < template.length && (maxCodePoints === undefined || [...out].length < maxCodePoints); ) {
    if (template[i] !== "{") {
      out += template[i];
      i += 1;
      continue;
    }
    const end = template.indexOf("}", i + 1);
    if (end === -1) {
      out += template[i];
      i += 1;
      continue;
    }
    const name = template.slice(i + 1, end);
    if (PLACEHOLDERS.includes(name as (typeof PLACEHOLDERS)[number])) {
      out += values[name as (typeof PLACEHOLDERS)[number]];
      i = end + 1;
      continue;
    }
    out += template.slice(i, end + 1);
    i = end + 1;
  }
  return maxCodePoints === undefined ? out : [...out].slice(0, maxCodePoints).join("");
}

export function unknownActionPlaceholder(template: string): string {
  const names = template.match(/\{[A-Za-z0-9_.-]+\}/g) ?? [];
  const unknown = names.find((token) => !PLACEHOLDERS.includes(token.slice(1, -1) as (typeof PLACEHOLDERS)[number]));
  return unknown ? `Use only these placeholders: ${PLACEHOLDERS.map((name) => `{${name}}`).join(" ")}.` : "";
}

/** Event fields a webhook may send. No address, email, or file path. */
export function actionWebhookPayload(event: StreamEvent): string {
  const values = placeholderValues(event);
  return JSON.stringify({
    v: 1,
    kind: values.kind,
    platform: values.platform,
    user: values.user,
    login: values.login,
    amount: values.amount,
    currency: values.currency,
    text: values.text,
    title: sanitizeEventText(event.title, 80),
    count: event.count,
    test: event.test === true,
  });
}

function placeholderValues(event: StreamEvent): Record<(typeof PLACEHOLDERS)[number], string> {
  return {
    user: sanitizeEventText(event.actor.displayName, 40),
    login: sanitizeEventText(event.actor.login, 40),
    amount: sanitizeEventText(event.amount?.display ?? "", 40),
    currency: sanitizeEventText(event.amount?.currency ?? "", 16),
    text: sanitizeEventText(event.text, 200),
    count: String(event.count),
    platform: event.platform,
    kind: event.kind,
  };
}

function privateHookHttp(): boolean {
  return typeof process !== "undefined" && readBrandEnvFlag("HOOK_PRIVATE_HTTP");
}

export function actorKey(event: StreamEvent): string {
  const who = event.actor.id || event.actor.login.toLowerCase() || "anonymous";
  return `${event.platform}:${who}`;
}

export interface ActionMemory {
  ruleAt: Record<string, number>;
  userAt: Record<string, number>;
  stepAt: number[];
  chatAt: number[];
  sent: { platform: string; text: string; at: number }[];
  postingIds: string[];
}

export function emptyActionMemory(): ActionMemory {
  return { ruleAt: {}, userAt: {}, stepAt: [], chatAt: [], sent: [], postingIds: [] };
}

export function rememberSent(memory: ActionMemory, platform: string, text: string, at: number): ActionMemory {
  const sent = memory.sent.filter((item) => at - item.at < ECHO_MS && at - item.at >= 0);
  const clean = text.trim();
  if (clean) sent.push({ platform, text: clean, at });
  return { ...memory, sent };
}

export function isActionEcho(memory: ActionMemory, platform: string, text: string, at: number): boolean {
  const clean = text.trim();
  return memory.sent.some((item) => item.platform === platform && item.text === clean && at - item.at < ECHO_MS && at - item.at >= 0);
}

export function isPostingActor(memory: ActionMemory, event: StreamEvent): boolean {
  const id = event.actor.id;
  const login = event.actor.login.toLowerCase();
  return memory.postingIds.some((item) => item === id || item.toLowerCase() === login);
}

/** True when this event may select the rule, before cooldowns and budgets. */
export function ruleMatches(rule: ActionRule, event: StreamEvent, memory: ActionMemory, at: number): boolean {
  if (!rule.enabled || rule.kinds.length === 0) return false;
  if (!rule.kinds.includes(event.kind)) return false;
  if (event.test && !rule.allowTest) return false;
  if (rule.platforms.length > 0 && !rule.platforms.includes(event.platform)) return false;
  if (event.provider && rule.providers.length > 0 && !rule.providers.includes(event.provider)) return false;
  if (event.kind === "chat.command") {
    if (!rule.command || commandToken(event.text) !== rule.command) return false;
    if (isPostingActor(memory, event)) return false;
    if (isActionEcho(memory, event.platform, event.text, at)) return false;
  }
  if (rule.rewardTitle) {
    if (event.kind !== "redeem") return false;
    if (event.title.trim().toLowerCase() !== rule.rewardTitle.trim().toLowerCase()) return false;
  }
  if (rule.minMinor !== null) {
    if (!event.amount || event.amount.currency !== rule.currency || event.amount.minor < rule.minMinor) return false;
  }
  return true;
}

export function cooldownOpen(rule: ActionRule, event: StreamEvent, memory: ActionMemory, now: number): boolean {
  const ruleReady = memory.ruleAt[rule.id] ?? 0;
  const userReady = memory.userAt[`${rule.id}:${actorKey(event)}`] ?? 0;
  return now >= ruleReady && now >= userReady;
}

export function noteCooldown(rule: ActionRule, event: StreamEvent, memory: ActionMemory, now: number): ActionMemory {
  return {
    ...memory,
    ruleAt: { ...memory.ruleAt, [rule.id]: now + rule.cooldownMs },
    userAt: { ...memory.userAt, [`${rule.id}:${actorKey(event)}`]: now + rule.userCooldownMs },
  };
}

export interface ActionJob {
  id: string;
  ruleId: string;
  eventId: string;
  steps: PlannedStep[];
}

export type PlannedStep =
  | { id: string; type: "chat"; run: true; text: string; platforms: ChatPlatform[] }
  | { id: string; type: "chat"; run: false; reason: "empty" | "refused" | "no-platform" }
  | { id: string; type: "sound"; run: true; path: string; volume: number; outputDeviceId: string }
  | { id: string; type: "sound"; run: false; reason: "unsafe-path" }
  | { id: string; type: "alert"; run: true; title: string; durationMs: number; path: string; volume: number; placement?: VideoPlacement }
  | { id: string; type: "webhook"; run: true; url: string; method: ActionWebhookMethod; body: string }
  | { id: string; type: "webhook"; run: false; reason: "bad-url" }
  | { id: string; type: "tts"; run: true; text: string }
  | { id: string; type: "tts"; run: false; reason: "empty" }
  | { id: string; type: "feature"; run: false; feature: string }
  | { id: string; type: string; run: false };

export interface ActionQueue {
  running: ActionJob | null;
  waiting: ActionJob[];
}

export function emptyQueue(): ActionQueue {
  return { running: null, waiting: [] };
}

export function enqueueJob(queue: ActionQueue, job: ActionJob, cap: number): { queue: ActionQueue; dropped: ActionJob[] } {
  if (!queue.running) return { queue: { running: job, waiting: queue.waiting.slice() }, dropped: [] };
  const waiting = queue.waiting.slice();
  const dropped: ActionJob[] = [];
  while (waiting.length >= cap) {
    const oldest = waiting.shift();
    if (oldest) dropped.push(oldest);
  }
  waiting.push(job);
  return { queue: { running: queue.running, waiting }, dropped };
}

export type ActionDecision =
  | { type: "off" }
  | { type: "none"; memory: ActionMemory; queue: ActionQueue }
  | { type: "enqueue"; memory: ActionMemory; queue: ActionQueue; jobs: ActionJob[]; dropped: string[] }
  | { type: "trip"; memory: ActionMemory; queue: ActionQueue; message: string };

/**
 * Match one event against the in-memory config.
 * `now` is a monotonic clock. This does not read or write a file, and it does not post chat.
 */
export function considerEvent(config: ActionsFile, event: StreamEvent, memory: ActionMemory, queue: ActionQueue, now: number): ActionDecision {
  if (!config.enabled) return { type: "off" };
  let nextMemory = pruneMemory(memory, now);
  let nextQueue = queue;
  const jobs: ActionJob[] = [];
  const dropped: string[] = [];
  for (const rule of config.rules) {
    if (!ruleMatches(rule, event, nextMemory, now) || !cooldownOpen(rule, event, nextMemory, now)) continue;
    const steps = planSteps(rule, event, config.sound);
    const chats = steps.filter((step) => step.type === "chat").length;
    const stepAt = nextMemory.stepAt.filter((at) => now - at < MINUTE_MS && now - at >= 0);
    const chatAt = nextMemory.chatAt.filter((at) => now - at < MINUTE_MS && now - at >= 0);
    if (stepAt.length + steps.length > config.limits.stepsPerMinute || chatAt.length + chats > config.limits.chatPerMinute) {
      return {
        type: "trip",
        memory: { ...nextMemory, stepAt, chatAt },
        queue: emptyQueue(),
        message: "Actions paused because too many ran in one minute.",
      };
    }
    const job: ActionJob = { id: `${rule.id}:${event.id}`, ruleId: rule.id, eventId: event.id, steps };
    const queued = enqueueJob(nextQueue, job, config.limits.queueCap);
    nextQueue = queued.queue;
    dropped.push(...queued.dropped.map((item) => item.id));
    nextMemory = noteCooldown(rule, event, nextMemory, now);
    nextMemory = {
      ...nextMemory,
      stepAt: [...stepAt, ...steps.map(() => now)],
      chatAt: [...chatAt, ...Array.from({ length: chats }, () => now)],
    };
    jobs.push(job);
  }
  if (jobs.length === 0) return { type: "none", memory: nextMemory, queue: nextQueue };
  return { type: "enqueue", memory: nextMemory, queue: nextQueue, jobs, dropped };
}

function planSteps(rule: ActionRule, event: StreamEvent, sound: { volume: number; outputDeviceId: string }): PlannedStep[] {
  return rule.steps.map((step) => {
    if (step.type === "chat" && !("preserved" in step)) {
      const platforms = chatPlatforms(step.platforms, event);
      if (platforms.length === 0) return { id: step.id, type: "chat", run: false, reason: "no-platform" };
      const line = interpolateActionChat(step.text, event);
      if (!line.ok) return { id: step.id, type: "chat", run: false, reason: line.reason };
      return { id: step.id, type: "chat", run: true, text: line.text, platforms };
    }
    if (step.type === "sound" && !("preserved" in step)) {
      if (!isSafeSoundPath(step.path)) return { id: step.id, type: "sound", run: false, reason: "unsafe-path" };
      return {
        id: step.id,
        type: "sound",
        run: true,
        path: step.path,
        volume: step.volume ?? sound.volume,
        outputDeviceId: sound.outputDeviceId,
      };
    }
    if (step.type === "alert" && !("preserved" in step)) {
      const title = interpolateActionChat(step.title, event);
      return {
        id: step.id,
        type: "alert",
        run: true,
        title: title.ok ? title.text : "Alert",
        durationMs: step.durationMs,
        path: step.path,
        volume: step.volume ?? sound.volume,
        placement: step.placement,
      };
    }
    if (step.type === "webhook" && !("preserved" in step)) {
      const url = checkHookUrl(step.url, privateHookHttp());
      if (!url) return { id: step.id, type: "webhook", run: false, reason: "bad-url" };
      const body = step.method === "GET" ? "" : step.body.trim() ? fillActionPlaceholders(step.body, event) : actionWebhookPayload(event);
      return { id: step.id, type: "webhook", run: true, url, method: step.method, body };
    }
    if (step.type === "tts" && !("preserved" in step)) {
      const text = fillActionPlaceholders(step.text || "{text}", event).trim();
      if (!text) return { id: step.id, type: "tts", run: false, reason: "empty" };
      return { id: step.id, type: "tts", run: true, text };
    }
    if (step.type === "feature" && !("preserved" in step)) {
      return { id: step.id, type: "feature", run: false, feature: step.feature };
    }
    return { id: step.id, type: step.type, run: false };
  });
}

function chatPlatforms(platforms: readonly ChatPlatform[], event: StreamEvent): ChatPlatform[] {
  if (platforms.length > 0) return [...platforms];
  if (event.platform === "twitch" || event.platform === "youtube" || event.platform === "kick") return [event.platform];
  return [];
}

function pruneMemory(memory: ActionMemory, now: number): ActionMemory {
  return {
    ...memory,
    stepAt: memory.stepAt.filter((at) => now - at < MINUTE_MS && now - at >= 0),
    chatAt: memory.chatAt.filter((at) => now - at < MINUTE_MS && now - at >= 0),
    sent: memory.sent.filter((item) => now - item.at < ECHO_MS && now - item.at >= 0),
  };
}

function commandToken(text: string): string {
  const token = text.trim().split(/\s+/)[0] ?? "";
  return commandName(token);
}

function commandName(value: unknown): string {
  const text = sanitizeEventText(value, 40).replace(/^!+/, "").toLowerCase();
  const match = /^[a-z0-9_]{1,40}/.exec(text);
  return match?.[0] ?? "";
}

function arrayOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return jsonObject(value);
}

function slug(value: string): string {
  const text = sanitizeEventText(value, NAME_MAX).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return text.slice(0, NAME_MAX);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}
