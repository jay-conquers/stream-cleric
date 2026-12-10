/**
 * On-stream alerts. One definition per event kind, edited in the app.
 * Spoken thank-yous for these kinds live here, not in a second list.
 * Defaults are generic sentences. No art, font, or sound is bundled.
 */

import { alertClipKind } from "./alert-media";
import { amountAllows, type BuiltinTtsSettings } from "./tts-builtin";
import { sanitizeEventText, type StreamEvent, type StreamEventKind, type StreamPlatform } from "./stream-event";

export const ALERTS_VERSION = 1;

export const ALERT_KINDS = [
  "follow",
  "sub",
  "resub",
  "gift",
  "raid",
  "cheer",
  "superchat",
  "supersticker",
  "membership",
  "gift-membership",
  "hype-train-begin",
  "hype-train-record",
  "goal-begin",
  "goal-end",
  "charity",
] as const;

export type AlertKind = (typeof ALERT_KINDS)[number];

/** Thank-you lines that moved onto the matching alert. Speech no longer reads these. */
export const ALERT_SPEECH_NOTICE_KINDS = ["follow", "sub", "resub", "subgift", "raid", "cheer", "superchat"] as const;

export function thankYouMovedToAlerts(kind: string): boolean {
  return (ALERT_SPEECH_NOTICE_KINDS as readonly string[]).includes(kind);
}

export const ALERT_KIND_LABELS: Record<AlertKind, string> = {
  follow: "Follow",
  sub: "Subscription",
  resub: "Resubscription",
  gift: "Gifted sub",
  raid: "Raid",
  cheer: "Cheer",
  superchat: "Super Chat",
  supersticker: "Super Sticker",
  membership: "YouTube membership",
  "gift-membership": "Gifted membership",
  "hype-train-begin": "Hype Train started",
  "hype-train-record": "Hype Train record",
  "goal-begin": "Goal started",
  "goal-end": "Goal reached",
  charity: "Charity donation",
};

const PLACEHOLDERS = [
  "user",
  "name",
  "username",
  "login",
  "amount",
  "currency",
  "text",
  "message",
  "count",
  "platform",
  "kind",
  "months",
  "level",
  "all_time_high_level",
  "goal_type",
  "target_amount",
  "charity_name",
] as const;

export const ALERT_PLACEHOLDERS = PLACEHOLDERS.map((name) => `{${name}}`).join(" ");

export interface AlertPlatforms {
  twitch: boolean;
  youtube: boolean;
  kick: boolean;
}

export interface AlertDefinition {
  id: string;
  kind: AlertKind;
  enabled: boolean;
  visualPath: string;
  soundPath: string;
  template: string;
  durationMs: number;
  /** 0–1. The overlay mixer still scales this. */
  volume: number;
  fade: boolean;
  /** Blank means any amount. Bits for a cheer. Major units for money. */
  minAmount: number | null;
  speak: boolean;
  speakTemplate: string;
  platforms: AlertPlatforms;
  giftWindowSec: number;
  raidDelaySec: number;
}

export interface AlertsFile {
  version: typeof ALERTS_VERSION;
  /** True after tts.json thank-yous were copied once. */
  migratedThankYous: boolean;
  alerts: AlertDefinition[];
}

const DEFAULT_COPY: Record<AlertKind, { template: string; speak: string; platforms: AlertPlatforms }> = {
  follow: {
    template: "{user} followed.",
    speak: "{user} followed.",
    platforms: { twitch: true, youtube: false, kick: true },
  },
  sub: {
    template: "{user} subscribed.",
    speak: "{user} subscribed. {message}",
    platforms: { twitch: true, youtube: false, kick: true },
  },
  resub: {
    template: "{user} subscribed for {months} months.",
    speak: "{user} subscribed for {months} months. {message}",
    platforms: { twitch: true, youtube: false, kick: true },
  },
  gift: {
    template: "{user} gifted {count}.",
    speak: "{user} gifted {count}.",
    platforms: { twitch: true, youtube: false, kick: true },
  },
  raid: {
    template: "{user} is raiding with {count} viewers.",
    speak: "{user} is raiding with {count} viewers.",
    platforms: { twitch: true, youtube: false, kick: false },
  },
  cheer: {
    template: "{user} cheered {count} bits.",
    speak: "{user} cheered {count}.",
    platforms: { twitch: true, youtube: false, kick: false },
  },
  superchat: {
    template: "{user} sent a Super Chat of {amount}.",
    speak: "{user} sent a Super Chat. {message}",
    platforms: { twitch: false, youtube: true, kick: false },
  },
  supersticker: {
    template: "{user} sent a Super Sticker.",
    speak: "{user} sent a Super Sticker.",
    platforms: { twitch: false, youtube: true, kick: false },
  },
  membership: {
    template: "{user} became a member.",
    speak: "{user} became a member.",
    platforms: { twitch: false, youtube: true, kick: false },
  },
  "gift-membership": {
    template: "{user} gifted a membership.",
    speak: "{user} gifted a membership.",
    platforms: { twitch: false, youtube: true, kick: false },
  },
  "hype-train-begin": {
    template: "A Hype Train started at level {level}.",
    speak: "A Hype Train started at level {level}.",
    platforms: { twitch: true, youtube: false, kick: false },
  },
  "hype-train-record": {
    template: "New Hype Train record: level {all_time_high_level}.",
    speak: "New Hype Train record: level {all_time_high_level}.",
    platforms: { twitch: true, youtube: false, kick: false },
  },
  "goal-begin": {
    template: "Goal started: {goal_type} to {target_amount}.",
    speak: "Goal started: {goal_type} to {target_amount}.",
    platforms: { twitch: true, youtube: false, kick: false },
  },
  "goal-end": {
    template: "Goal reached: {goal_type} {target_amount}.",
    speak: "Goal reached: {goal_type} {target_amount}.",
    platforms: { twitch: true, youtube: false, kick: false },
  },
  charity: {
    template: "{username} donated {amount} {currency} to {charity_name}.",
    speak: "{username} donated {amount} {currency} to {charity_name}.",
    platforms: { twitch: true, youtube: false, kick: false },
  },
};

const MIN_KINDS = new Set<AlertKind>(["cheer", "superchat", "supersticker", "charity"]);

export function alertUsesMinimum(kind: AlertKind): boolean {
  return MIN_KINDS.has(kind);
}

export function defaultAlert(kind: AlertKind): AlertDefinition {
  const copy = DEFAULT_COPY[kind];
  return {
    id: kind,
    kind,
    enabled: false,
    visualPath: "",
    soundPath: "",
    template: copy.template,
    durationMs: 6_000,
    volume: 0.7,
    fade: true,
    minAmount: null,
    speak: false,
    speakTemplate: copy.speak,
    platforms: { ...copy.platforms },
    giftWindowSec: 4,
    raidDelaySec: 0,
  };
}

export function defaultAlertsFile(): AlertsFile {
  return {
    version: ALERTS_VERSION,
    migratedThankYous: false,
    alerts: ALERT_KINDS.map((kind) => defaultAlert(kind)),
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function platformsOf(value: unknown, fallback: AlertPlatforms): AlertPlatforms {
  const row = value && typeof value === "object" ? (value as Partial<AlertPlatforms>) : {};
  return {
    twitch: typeof row.twitch === "boolean" ? row.twitch : fallback.twitch,
    youtube: typeof row.youtube === "boolean" ? row.youtube : fallback.youtube,
    kick: typeof row.kick === "boolean" ? row.kick : fallback.kick,
  };
}

function visualPath(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  const kind = alertClipKind(text);
  return kind === "image" || kind === "video" ? text : "";
}

function soundPath(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return alertClipKind(text) === "audio" ? text : "";
}

function normalizeAlert(value: unknown, kind: AlertKind): AlertDefinition {
  const base = defaultAlert(kind);
  const row = value && typeof value === "object" ? (value as Partial<AlertDefinition>) : {};
  const min = typeof row.minAmount === "number" && Number.isFinite(row.minAmount) && row.minAmount > 0 ? Math.round(row.minAmount) : null;
  return {
    ...base,
    id: kind,
    kind,
    enabled: row.enabled === true,
    visualPath: visualPath(row.visualPath),
    soundPath: soundPath(row.soundPath),
    template: sanitizeEventText(row.template, 200) || base.template,
    durationMs: clampInt(row.durationMs, 1_000, 30_000, base.durationMs),
    volume: clampVolume(row.volume, base.volume),
    fade: row.fade !== false,
    minAmount: alertUsesMinimum(kind) ? min : null,
    speak: row.speak === true,
    speakTemplate: sanitizeEventText(row.speakTemplate, 400) || base.speakTemplate,
    platforms: platformsOf(row.platforms, base.platforms),
    giftWindowSec: kind === "gift" ? clampInt(row.giftWindowSec, 1, 60, base.giftWindowSec) : base.giftWindowSec,
    raidDelaySec: kind === "raid" ? clampInt(row.raidDelaySec, 0, 120, base.raidDelaySec) : 0,
  };
}

function clampVolume(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(1, Math.max(0, number));
}

export function normalizeAlerts(value: unknown): AlertsFile {
  const row = value && typeof value === "object" ? (value as Partial<AlertsFile>) : {};
  const listed = Array.isArray(row.alerts) ? row.alerts : [];
  const alerts = ALERT_KINDS.map((kind) => {
    const found = listed.find((item) => item && typeof item === "object" && (item as AlertDefinition).kind === kind);
    return normalizeAlert(found, kind);
  });
  return {
    version: ALERTS_VERSION,
    migratedThankYous: row.migratedThankYous === true,
    alerts,
  };
}

const TTS_KIND_TO_ALERT: Record<string, AlertKind> = {
  follow: "follow",
  sub: "sub",
  resub: "resub",
  subgift: "gift",
  raid: "raid",
  cheer: "cheer",
  superchat: "superchat",
};

function stripMessage(template: string): string {
  return template.replaceAll("{message}", "").replaceAll("{text}", "").replace(/\s+/g, " ").trim();
}

/** Copy spoken thank-yous once. A membership is never turned into a subscription. */
export function migrateThankYous(file: AlertsFile, tts: BuiltinTtsSettings): AlertsFile {
  if (file.migratedThankYous) return file;
  const alerts = file.alerts.map((alert) => {
    const from = Object.entries(TTS_KIND_TO_ALERT).find(([, kind]) => kind === alert.kind)?.[0];
    if (!from) return alert;
    const flags = tts.triggerPlatforms[from as keyof typeof tts.triggerPlatforms];
    const template = tts.templates[from as keyof typeof tts.templates] || alert.speakTemplate;
    const speakTemplate = (from === "sub" || from === "resub") && !tts.readSubMessage ? stripMessage(template) || alert.speakTemplate : template;
    const enabled = tts.events === true && tts.eventKinds.includes(from);
    return {
      ...alert,
      enabled,
      speak: enabled,
      speakTemplate: sanitizeEventText(speakTemplate, 400) || alert.speakTemplate,
      template: sanitizeEventText(speakTemplate, 200) || alert.template,
      platforms: flags ? { twitch: flags.twitch, youtube: flags.youtube, kick: flags.kick } : alert.platforms,
      minAmount: alert.kind === "cheer" && tts.bitsMin > 0 ? tts.bitsMin : alert.kind === "superchat" && tts.superChatMin > 0 ? tts.superChatMin : alert.minAmount,
      giftWindowSec: alert.kind === "gift" ? tts.giftWindowSec : alert.giftWindowSec,
      raidDelaySec: alert.kind === "raid" ? tts.raidDelaySec : alert.raidDelaySec,
    };
  });
  return { ...file, migratedThankYous: true, alerts };
}

export interface AlertSubscriptions {
  hype: boolean;
  goals: boolean;
  charity: boolean;
  kick: boolean;
}

const KICK_KINDS = new Set<AlertKind>(["follow", "sub", "resub", "gift"]);

export function alertSubscriptions(file: AlertsFile): AlertSubscriptions {
  const enabled = file.alerts.filter((alert) => alert.enabled);
  return {
    hype: enabled.some((alert) => alert.kind === "hype-train-begin" || alert.kind === "hype-train-record"),
    goals: enabled.some((alert) => alert.kind === "goal-begin" || alert.kind === "goal-end"),
    charity: enabled.some((alert) => alert.kind === "charity"),
    kick: enabled.some((alert) => alert.platforms.kick && KICK_KINDS.has(alert.kind)),
  };
}

function platformOn(alert: AlertDefinition, event: StreamEvent): boolean {
  if (event.platform === "twitch") return alert.platforms.twitch;
  if (event.platform === "youtube") return alert.platforms.youtube;
  if (event.platform === "kick") return alert.platforms.kick;
  return false;
}

function amountOk(alert: AlertDefinition, event: StreamEvent): boolean {
  if (!alertUsesMinimum(alert.kind) || alert.minAmount == null || alert.minAmount <= 0) return true;
  if (alert.kind === "cheer") return (event.amount?.minor ?? 0) >= alert.minAmount;
  return amountAllows(alert.minAmount, event.amount?.display ?? "");
}

/** True when this definition should play for the event. A membership is not a subscription. */
export function alertMatches(alert: AlertDefinition, event: StreamEvent, allowTest = false): boolean {
  if (event.test && !allowTest) return false;
  if (!allowTest && !alert.enabled) return false;
  if (alert.kind !== event.kind) return false;
  if (!platformOn(alert, event)) return false;
  return amountOk(alert, event);
}

function valuesFor(event: StreamEvent): Record<(typeof PLACEHOLDERS)[number], string> {
  const user = sanitizeEventText(event.actor.displayName, 40) || "someone";
  const amount = sanitizeEventText(event.amount?.display ?? "", 40);
  const text = sanitizeEventText(event.text, 200);
  const fields = event.fields ?? {};
  return {
    user,
    name: user,
    username: fields.username || user,
    login: sanitizeEventText(event.actor.login, 40),
    amount,
    currency: sanitizeEventText(event.amount?.currency ?? "", 16),
    text,
    message: text,
    count: String(event.count),
    platform: event.platform,
    kind: event.kind,
    months: fields.months || (event.kind === "resub" ? String(event.count) : ""),
    level: fields.level || "",
    all_time_high_level: fields.all_time_high_level || "",
    goal_type: fields.goal_type || "",
    target_amount: fields.target_amount || "",
    charity_name: fields.charity_name || "",
  };
}

/** Insert placeholders once. Viewer text is not scanned again. */
export function fillAlertTemplate(template: string, event: StreamEvent): string {
  const values = valuesFor(event);
  let out = "";
  for (let i = 0; i < template.length && [...out].length < 400; ) {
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
  return sanitizeEventText(out, 400).replace(/\s+/g, " ").trim();
}

export interface GiftHold {
  user: string;
  count: number;
  at: number;
  event: StreamEvent;
}

/** Group gifted subs from one person. The count is the sum of the events in the window. */
export function addAlertGift(
  holds: readonly GiftHold[],
  event: StreamEvent,
  now: number,
  windowMs: number,
): { holds: GiftHold[]; ready: StreamEvent[] } {
  const ready = holds.filter((hold) => now - hold.at >= windowMs).map((hold) => withCount(hold));
  const open = holds.filter((hold) => now - hold.at < windowMs).map((hold) => ({ ...hold }));
  const user = event.actor.displayName || event.actor.login;
  const existing = open.find((hold) => hold.user.toLowerCase() === user.toLowerCase());
  if (existing) {
    existing.count += event.count;
    existing.at = now;
    existing.event = event;
  } else {
    open.push({ user, count: event.count, at: now, event });
  }
  return { holds: open, ready };
}

export function flushAlertGifts(holds: readonly GiftHold[]): StreamEvent[] {
  return holds.map((hold) => withCount(hold));
}

function withCount(hold: GiftHold): StreamEvent {
  return { ...hold.event, count: hold.count, actor: { ...hold.event.actor, displayName: hold.user || hold.event.actor.displayName } };
}

/** A sample event for Send test alert. It does not come from a live platform. */
export function sampleAlertEvent(kind: AlertKind, now = Date.now()): StreamEvent {
  const platform: StreamPlatform = DEFAULT_COPY[kind].platforms.youtube && !DEFAULT_COPY[kind].platforms.twitch ? "youtube" : "twitch";
  const base = {
    v: 1 as const,
    id: `test:${kind}`,
    sourceId: `test:${kind}`,
    kind: kind as StreamEventKind,
    platform,
    provider: "" as const,
    channel: "channel",
    at: now,
    actor: { id: "test", login: "test", displayName: "Test" },
    amount: null,
    text: "Hello from the test.",
    title: "",
    fields: {} as Record<string, string>,
    count: 1,
    test: true,
    origin: "live" as const,
  };
  if (kind === "cheer") return { ...base, amount: { minor: 100, currency: "BITS", display: "100 bits" }, count: 100 };
  if (kind === "superchat" || kind === "charity") return { ...base, amount: { minor: 500, currency: "USD", display: "5.00 USD" }, fields: { charity_name: "Example charity", username: "Test" } };
  if (kind === "resub") return { ...base, count: 6, fields: { months: "6" } };
  if (kind === "gift" || kind === "raid") return { ...base, count: 5 };
  if (kind === "hype-train-begin") return { ...base, count: 2, fields: { level: "2", all_time_high_level: "4" } };
  if (kind === "hype-train-record") return { ...base, count: 5, fields: { level: "5", all_time_high_level: "5" } };
  if (kind === "goal-begin" || kind === "goal-end") return { ...base, count: 10, fields: { goal_type: "followers", target_amount: "10" } };
  return base;
}
