/**
 * Plays one stream alert at a time and, when asked, speaks with it.
 * Channel-point redeems stay on their own queue.
 */

import path from "node:path";
import { defaultThanks, THANK_KINDS, type ThanksSettings } from "../shared/bot-model";
import type { ChatMessage } from "../shared/types";
import {
  ALERT_KINDS,
  addAlertGift,
  alertMatches,
  alertSubscriptions,
  defaultAlertsFile,
  fillAlertTemplate,
  flushAlertGifts,
  migrateReactions,
  migrateThankYous,
  normalizeAlerts,
  retireMovedSpeechKinds,
  sampleAlertEvent,
  type AlertDefinition,
  type AlertsFile,
  type GiftHold,
} from "../shared/alerts";
import { readJson, writePrivateJson } from "../shared/private-file";
import type { PresentationLock } from "../shared/presentation-lock";
import { eventFromChatMessage, type StreamEvent } from "../shared/stream-event";
import { CHEER_DEDUPE_MS } from "../shared/feed-toggles";
import { ALERT_OVERLAY_OFFLINE } from "../shared/alert-overlay";
import { readAlertClip } from "./actions/alert-clip";
import type { AlertMedia } from "./alert-media";
import { loadTtsSettings, saveTtsSettings, ttsSettingsPath } from "./tts/settings-file";
import type { BuiltinSpeech } from "./tts/builtin";

type AlertSpeech = Pick<BuiltinSpeech, "offer">;
type CheerVia = "irc" | "eventsub";

/** A redelivered notification carries the same id; keep ids long enough for a reconnect replay. */
const CHEER_ID_DEDUPE_MS = 10 * 60_000;

export interface StreamAlertFrame {
  type: "stream-alert";
  id: string;
  text: string;
  durationMs: number;
  fade: boolean;
  volume: number;
  visual: "" | "image" | "video";
  visualClip: string;
  soundClip: string;
}

export class EventAlerts {
  private file: AlertsFile;
  private migrationPending = false;
  private chain: Promise<void> = Promise.resolve();
  private gifts: GiftHold[] = [];
  private giftTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<(event: StreamEvent) => void>();
  /** Cheers already announced, so a redelivery or the other route cannot announce twice. */
  private cheerAnnouncements: { id: string; key: string; via: CheerVia | ""; at: number }[] = [];

  constructor(
    private readonly deps: {
      dir: string;
      media: AlertMedia;
      lock: PresentationLock;
      speech: AlertSpeech;
      holdClip: (bytes: Uint8Array, mime: string) => string;
      registerClips: () => void;
      broadcast: (event: unknown) => void;
      /** Pages currently connected to `/ws/alerts`. A test with zero pages would play nowhere. */
      overlayCount: () => number;
      /** Chat reply for an event. Twitch, YouTube, or Kick. Tips post on Twitch. */
      say?: (platform: "twitch" | "youtube" | "kick", text: string) => void;
      log: { info: (message: string, extra?: Record<string, unknown>) => void; error: (message: string, extra?: Record<string, unknown>) => void };
      onSaved?: () => void;
    },
  ) {
    this.file = this.read();
  }

  screen(): AlertsFile {
    this.flushMigration();
    return this.file;
  }

  subscriptions(): ReturnType<typeof alertSubscriptions> {
    return alertSubscriptions(this.file);
  }

  /**
   * Extra listeners on the event-acceptance path, mirroring ChatBus.subscribe.
   * The recorder uses this to see every StreamEvent, whether or not an alert
   * matches. A listener failure never affects the alert.
   */
  subscribe(listener: (event: StreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  offerChat(message: ChatMessage): void {
    const event = eventFromChatMessage(message);
    if (!event) return;
    this.offer(event, event.kind === "cheer" ? message.cheerVia ?? "irc" : undefined);
  }

  offer(event: StreamEvent, via?: CheerVia): void {
    if (event.kind === "cheer" && this.duplicateCheer(event, via)) {
      this.deps.log.info("duplicate cheer alert dropped", { eventId: event.id, user: event.actor.displayName, via: via ?? "" });
      return;
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Signals are an enhancement; alerts still run.
      }
    }
    const alert = this.file.alerts.find((item) => alertMatches(item, event));
    if (!alert) return;
    if (alert.kind === "gift") {
      this.queueGift(alert, event);
      return;
    }
    this.enqueue(alert, event, alert.kind === "raid" ? alert.raidDelaySec * 1000 : 0);
  }

  /**
   * One announcement per cheer event. The event id covers a redelivered
   * notification; the user-and-bits key covers the same cheer arriving on
   * both the IRC and EventSub routes. Two cheers on one route keep their
   * own ids, so a second genuine cheer still announces.
   */
  private duplicateCheer(event: StreamEvent, via: CheerVia | undefined, now = Date.now()): boolean {
    this.cheerAnnouncements = this.cheerAnnouncements.filter((item) => now - item.at <= CHEER_ID_DEDUPE_MS);
    const key = cheerEventKey(event);
    const found = this.cheerAnnouncements.find((item) => {
      if (item.id === event.id) return true;
      return Boolean(via && item.via && item.via !== via && item.key === key && now - item.at <= CHEER_DEDUPE_MS);
    });
    if (found) return true;
    this.cheerAnnouncements.push({ id: event.id, key, via: via ?? "", at: now });
    return false;
  }

  save(value: unknown): Promise<AlertsFile> {
    const next = normalizeAlerts({
      ...(value && typeof value === "object" ? value : {}),
      version: 1,
      migratedThankYous: true,
      migratedReactions: true,
    });
    const previous = this.file;
    this.file = next;
    return writePrivateJson(this.filePath(), next).then(
      () => {
        this.retireCopiedThanks();
        this.deps.onSaved?.();
        return this.file;
      },
      (err: unknown) => {
        this.file = previous;
        return Promise.reject(err);
      },
    );
  }

  test(draft: unknown): Promise<void> {
    const row = draft && typeof draft === "object" ? (draft as { kind?: unknown }) : {};
    const kind = ALERT_KINDS.find((item) => item === row.kind);
    if (!kind) return Promise.reject(new Error("Choose an alert first."));
    const body = draft && typeof draft === "object" ? (draft as Record<string, unknown>) : {};
    const alert = normalizeAlerts({ version: 1, migratedThankYous: true, alerts: [{ ...body, kind, enabled: true }] }).alerts.find((item) => item.kind === kind);
    if (!alert) return Promise.reject(new Error("Choose an alert first."));
    if (this.deps.overlayCount() <= 0) {
      this.deps.log.info("test alert skipped", { message: ALERT_OVERLAY_OFFLINE });
      return Promise.reject(new Error(ALERT_OVERLAY_OFFLINE));
    }
    const event = sampleAlertEvent(kind);
    return this.play(alert, event);
  }

  private read(): AlertsFile {
    const raw = readJson(this.filePath());
    let file = raw == null ? defaultAlertsFile() : normalizeAlerts(raw);
    const tts = loadTtsSettings(ttsSettingsPath(this.deps.dir));
    const thanks = this.readThanks();
    const pending = !file.migratedThankYous || !file.migratedReactions;
    if (!file.migratedThankYous) file = migrateThankYous(file, tts);
    if (!file.migratedReactions) file = migrateReactions(file, tts, thanks);
    this.migrationPending = pending;
    return file;
  }

  /** Write a migration once the alerts screen is read, after the constructor has returned. */
  private flushMigration(): void {
    if (!this.migrationPending) return;
    this.migrationPending = false;
    const file = this.file;
    void writePrivateJson(this.filePath(), file).then(() => {
      this.retireCopiedThanks();
    }).catch((err: unknown) => {
      this.migrationPending = true;
      this.deps.log.error("alert migration was not saved", { message: err instanceof Error ? err.message : "save failed" });
    });
  }

  private readThanks(): ThanksSettings {
    const raw = readJson(path.join(this.deps.dir, "bot.json"));
    const row = raw && typeof raw === "object" ? (raw as { thanks?: unknown }).thanks : undefined;
    return thanksFrom(row);
  }

  private retireSpeech(file: string, tts: ReturnType<typeof loadTtsSettings>): void {
    if (readJson(file) == null) return;
    const next = retireMovedSpeechKinds(tts);
    if (next === tts) return;
    void saveTtsSettings(file, next).catch((err: unknown) => {
      this.deps.log.error("speech thank-yous were not retired", { message: err instanceof Error ? err.message : "save failed" });
    });
  }

  /** Turn off the old speech and chat thank-yous after the alert file has been saved. */
  private retireCopiedThanks(): void {
    this.retireSpeech(ttsSettingsPath(this.deps.dir), loadTtsSettings(ttsSettingsPath(this.deps.dir)));
    this.retireChatThanks(this.readThanks());
  }

  /** Turn off bot chat thank-yous after they have been copied. Templates stay. */
  private retireChatThanks(thanks: ThanksSettings): void {
    if (!THANK_KINDS.some((kind) => thanks[kind].enabled)) return;
    const file = path.join(this.deps.dir, "bot.json");
    const raw = readJson(file);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const next = { ...thanks };
    for (const kind of THANK_KINDS) next[kind] = { ...next[kind], enabled: false };
    void writePrivateJson(file, { ...raw, thanks: next }).catch((err: unknown) => {
      this.deps.log.error("chat thank-yous were not retired", { message: err instanceof Error ? err.message : "save failed" });
    });
  }

  private filePath(): string {
    return path.join(this.deps.dir, "alerts.json");
  }

  private queueGift(alert: AlertDefinition, event: StreamEvent): void {
    const now = Date.now();
    const grouped = addAlertGift(this.gifts, event, now, alert.giftWindowSec * 1000);
    this.gifts = grouped.holds;
    for (const ready of grouped.ready) this.enqueue(alert, ready, 0);
    if (this.giftTimer) clearTimeout(this.giftTimer);
    this.giftTimer = setTimeout(() => {
      const pending = flushAlertGifts(this.gifts);
      this.gifts = [];
      this.giftTimer = null;
      const current = this.file.alerts.find((item) => item.kind === "gift" && (item.enabled || item.chat));
      if (!current) return;
      for (const item of pending) this.enqueue(current, item, 0);
    }, alert.giftWindowSec * 1000);
    this.giftTimer.unref?.();
  }

  private enqueue(alert: AlertDefinition, event: StreamEvent, delayMs: number): void {
    const releaseRaid = alert.kind === "raid" ? this.deps.lock.reserveRaid() : () => undefined;
    this.chain = this.chain
      .then(async () => {
        try {
          if (delayMs > 0) await wait(delayMs);
          await this.play(alert, event);
        } finally {
          releaseRaid();
        }
      })
      .catch((err: unknown) => {
        this.deps.log.error("alert failed", { message: err instanceof Error ? err.message : "alert failed" });
      });
  }

  /** On-screen alert and its spoken line. A test still plays while muted. Chat replies do not use this. */
  private shown(alert: AlertDefinition, event: StreamEvent): boolean {
    if (!alert.enabled) return false;
    if (event.test) return true;
    return this.file.muted !== true;
  }

  private async play(alert: AlertDefinition, event: StreamEvent): Promise<void> {
    const show = this.shown(alert, event);
    const text = fillAlertTemplate(alert.template, event);
    const spoken = show && alert.speak ? fillAlertTemplate(alert.speakTemplate, event) : "";
    const chatLine = alert.chat ? fillAlertTemplate(alert.chatTemplate, event) : "";
    if (show || spoken) {
      this.deps.log.info("event alert fired", {
        kind: alert.kind,
        eventKind: event.kind,
        eventId: event.id,
        user: event.actor.displayName,
        show,
        speak: spoken !== "",
      });
    }
    if (!show && !spoken) {
      this.say(event, chatLine);
      return;
    }
    await this.deps.lock.acquire("alert");
    try {
      if (show) {
        const frame = await this.frame(alert, text);
        this.deps.broadcast(frame);
      }
      const speech = spoken
        ? new Promise<void>((resolve) => {
            this.deps.log.info("alert speech enqueued", {
              kind: alert.kind,
              eventKind: event.kind,
              eventId: event.id,
              user: event.actor.displayName,
            });
            const result = this.deps.speech.offer({
              platform: event.platform === "donation" ? "twitch" : event.platform,
              user: event.actor.displayName,
              text: spoken,
              exempt: true,
              alert: true,
              withAlert: true,
              onDone: () => resolve(),
            });
            if (!result.ok) resolve();
          })
        : Promise.resolve();
      this.say(event, chatLine);
      await Promise.all([wait(show ? alert.durationMs + (alert.fade ? 250 : 0) : 0), speech]);
    } finally {
      this.deps.lock.release();
    }
  }

  private say(event: StreamEvent, line: string): void {
    if (!line) return;
    // Rumble is read-only: no reply can be posted there, and a Rumble alert's
    // thank-you must not leak onto Twitch through the fallthrough below.
    if (event.platform === "rumble") return;
    const platform: "twitch" | "youtube" | "kick" = event.platform === "youtube" ? "youtube" : event.platform === "kick" ? "kick" : "twitch";
    try {
      this.deps.say?.(platform, line);
    } catch (err) {
      this.deps.log.error("alert chat failed", { message: err instanceof Error ? err.message : "chat failed" });
    }
  }

  private async frame(alert: AlertDefinition, text: string): Promise<StreamAlertFrame> {
    let visual: "" | "image" | "video" = "";
    let visualClip = "";
    let soundClip = "";
    try {
      if (alert.visualPath) {
        const file = await readAlertClip(alert.visualPath, this.deps.media);
        if (file.kind === "image" || file.kind === "video") {
          this.deps.registerClips();
          visual = file.kind;
          visualClip = this.deps.holdClip(file.bytes, file.mime);
        }
      }
      if (alert.soundPath) {
        const file = await readAlertClip(alert.soundPath, this.deps.media);
        if (file.kind === "audio") {
          this.deps.registerClips();
          soundClip = this.deps.holdClip(file.bytes, file.mime);
        }
      }
    } catch (err) {
      this.deps.log.info("alert file skipped", { message: err instanceof Error ? err.message : "file skipped" });
    }
    return {
      type: "stream-alert",
      id: `${alert.kind}-${Date.now()}`,
      text,
      durationMs: alert.durationMs,
      fade: alert.fade,
      volume: alert.volume,
      visual,
      visualClip,
      soundClip,
    };
  }
}

function thanksFrom(value: unknown): ThanksSettings {
  const base = defaultThanks();
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  for (const kind of THANK_KINDS) {
    const item = row[kind] && typeof row[kind] === "object" ? (row[kind] as Record<string, unknown>) : null;
    if (!item) continue;
    const template = typeof item.template === "string" && item.template.trim() ? item.template.trim().slice(0, 450) : base[kind].template;
    base[kind] = { enabled: item.enabled === true, template };
  }
  return base;
}

function wait(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** The same key the feed uses for cheer duplicates, read from the stream event. */
function cheerEventKey(event: StreamEvent): string {
  const bits = event.amount?.minor ?? 0;
  if (event.actor.id) return `${event.actor.id}|${bits}`;
  const text = event.text.toLowerCase().replace(/\s+/g, " ").trim();
  return `anon|${bits}|${text}`;
}
