/**
 * Plays one stream alert at a time and, when asked, speaks with it.
 * Channel-point redeems stay on their own queue.
 */

import path from "node:path";
import type { ChatMessage } from "../shared/types";
import {
  ALERT_KINDS,
  addAlertGift,
  alertMatches,
  alertSubscriptions,
  defaultAlertsFile,
  fillAlertTemplate,
  flushAlertGifts,
  migrateThankYous,
  normalizeAlerts,
  sampleAlertEvent,
  type AlertDefinition,
  type AlertsFile,
  type GiftHold,
} from "../shared/alerts";
import { readJson, writePrivateJson } from "../shared/private-file";
import type { PresentationLock } from "../shared/presentation-lock";
import { eventFromChatMessage, type StreamEvent } from "../shared/stream-event";
import { ALERT_OVERLAY_OFFLINE } from "../shared/alert-overlay";
import { readAlertClip } from "./actions/alert-clip";
import type { AlertMedia } from "./alert-media";
import { loadTtsSettings, ttsSettingsPath } from "./tts/settings-file";
import type { BuiltinSpeech } from "./tts/builtin";

type AlertSpeech = Pick<BuiltinSpeech, "offer">;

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
  private chain: Promise<void> = Promise.resolve();
  private gifts: GiftHold[] = [];
  private giftTimer: ReturnType<typeof setTimeout> | null = null;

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
      log: { info: (message: string, extra?: Record<string, unknown>) => void; error: (message: string, extra?: Record<string, unknown>) => void };
      onSaved?: () => void;
    },
  ) {
    this.file = this.read();
  }

  screen(): AlertsFile {
    return this.file;
  }

  subscriptions(): ReturnType<typeof alertSubscriptions> {
    return alertSubscriptions(this.file);
  }

  offerChat(message: ChatMessage): void {
    const event = eventFromChatMessage(message);
    if (event) this.offer(event);
  }

  offer(event: StreamEvent): void {
    const alert = this.file.alerts.find((item) => alertMatches(item, event));
    if (!alert) return;
    if (alert.kind === "gift") {
      this.queueGift(alert, event);
      return;
    }
    this.enqueue(alert, event, alert.kind === "raid" ? alert.raidDelaySec * 1000 : 0);
  }

  save(value: unknown): Promise<AlertsFile> {
    const next = normalizeAlerts({ ...(value && typeof value === "object" ? value : {}), version: 1, migratedThankYous: true });
    const previous = this.file;
    this.file = next;
    return writePrivateJson(this.filePath(), next).then(
      () => {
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
    if (!file.migratedThankYous) {
      file = migrateThankYous(file, loadTtsSettings(ttsSettingsPath(this.deps.dir)));
    }
    return file;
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
      const current = this.file.alerts.find((item) => item.kind === "gift" && item.enabled);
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

  private async play(alert: AlertDefinition, event: StreamEvent): Promise<void> {
    await this.deps.lock.acquire("alert");
    try {
      const text = fillAlertTemplate(alert.template, event);
      const spoken = alert.speak ? fillAlertTemplate(alert.speakTemplate, event) : "";
      const frame = await this.frame(alert, text);
      this.deps.broadcast(frame);
      const speech = spoken
        ? new Promise<void>((resolve) => {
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
      await Promise.all([wait(alert.durationMs + (alert.fade ? 250 : 0)), speech]);
    } finally {
      this.deps.lock.release();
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

function wait(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
