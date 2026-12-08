import path from "node:path";
import type { ActionSayPlatform, ActionSayResult } from "../../../packages/bot/src/action-say.ts";
import {
  ACTIONS_VERSION,
  considerEvent,
  emptyActionMemory,
  emptyQueue,
  normalizeActions,
  rememberSent,
  type ActionJob,
  type ActionMemory,
  type ActionQueue,
} from "../../shared/actions";
import { cheerBits } from "../../shared/feed-toggles";
import { readJson, writePrivateJson } from "../../shared/private-file";
import { redactError } from "../../shared/redact";
import { alertEventFrame, streamEventFrame, type EventSocketFrame } from "../../shared/event-frame";
import { eventFromDeskLine, eventFromIrcCheer, eventFromRedeem, type StreamEvent } from "../../shared/stream-event";
import type { ChatMessage } from "../../shared/types";

export interface RedeemOffer {
  redemptionId: string;
  rewardTitle: string;
  userName: string;
  userLogin: string;
  userId: string;
  userInput: string;
  channel: string;
}

/**
 * Matches stream events against actions.json.
 * Chat steps post through the bot. Sound steps play on the alert overlay.
 * Accepted events are published on /ws/events while actions are enabled.
 * A layout that is on also publishes that scrubbed frame, then returns
 * without running steps when actions are off.
 * A missing file, a refused file, and `enabled: false` run no steps and write nothing.
 * With no layout on, they publish nothing either.
 */
export class ActionRunner {
  private memory: ActionMemory = emptyActionMemory();
  private queue: ActionQueue = emptyQueue();
  private chain: Promise<void> = Promise.resolve();
  private breaker = false;
  private notes: { at: number; ruleId: string; kind: string; step: string; result: string }[] = [];

  constructor(private readonly deps: {
    dir: string;
    log: {
      info: (message: string, fields?: Record<string, unknown>) => void;
      error: (message: string, fields?: Record<string, unknown>) => void;
    };
    post: (text: string, platforms: ActionSayPlatform[]) => Promise<ActionSayResult>;
    play?: (sound: { path: string; volume: number }) => Promise<void>;
    hook?: (call: { url: string; method: "GET" | "POST" | "PUT" | "PATCH"; body: string }) => Promise<{ code: string }>;
    show?: (clip: {
      path: string;
      volume: number;
      durationMs: number;
      title: string;
      user: string;
      amount: string;
      text: string;
      placement?: import("../../shared/redeems").VideoPlacement;
    }) => Promise<void>;
    publish?: (frame: EventSocketFrame) => void;
    /** True when a version-1 overlay layout is on. Absent means no layout. */
    layoutActive?: () => boolean;
    speak?: (line: { platform: string; user: string; text: string }) => void;
    postingIds: () => string[];
    now?: () => number;
    /** Log, pause, or the rate-limit write changed what the actions page shows. */
    onActivity?: () => void;
  }) {}

  offerChat(message: ChatMessage): void {
    if (message.noticeKind === "redemption") return;
    const event = this.eventFromChat(message);
    if (event) this.offer(event);
  }

  offerRedeem(redemption: RedeemOffer): void {
    const event = eventFromRedeem({
      sourceId: redemption.redemptionId,
      channel: redemption.channel,
      title: redemption.rewardTitle,
      text: redemption.userInput,
      actor: { id: redemption.userId, login: redemption.userLogin, displayName: redemption.userName },
    });
    if (event) this.offer(event);
  }

  activity(): { paused: boolean; log: { at: number; ruleId: string; kind: string; step: string; result: string }[] } {
    return { paused: this.breaker, log: this.notes.slice(-40) };
  }

  clearBreaker(): void {
    if (!this.breaker) return;
    this.breaker = false;
    this.notify();
  }

  settled(): Promise<void> {
    return this.chain;
  }

  private eventFromChat(message: ChatMessage): StreamEvent | null {
    const base = {
      sourceId: message.id,
      channel: message.channel,
      text: message.plainText,
      at: message.timestamp,
      actor: { id: message.authorId, login: message.username, displayName: message.displayName },
    };
    if (message.noticeKind === "cheer" && message.platform === "twitch") {
      const bits = cheerBits(message);
      if (bits) return eventFromIrcCheer({ ...base, bits, anonymous: !message.authorId });
    }
    if (message.noticeKind === "raid") {
      const viewers = /^(\d+) viewers$/.exec(message.amount ?? "");
      return eventFromDeskLine({
        ...base,
        platform: message.platform,
        noticeKind: "raid",
        count: viewers ? Number(viewers[1]) : undefined,
      });
    }
    if (message.noticeKind === "subgift") {
      const gifts = /^(\d+)/.exec(message.amount ?? "");
      return eventFromDeskLine({
        ...base,
        platform: message.platform,
        noticeKind: "subgift",
        count: gifts ? Number(gifts[1]) : undefined,
      });
    }
    return eventFromDeskLine({ ...base, platform: message.platform, noticeKind: message.noticeKind });
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : performance.now();
  }

  offerStream(event: StreamEvent): void {
    this.offer(event);
  }

  private offer(event: StreamEvent): void {
    const file = path.join(this.deps.dir, "actions.json");
    const raw = readJson(file);
    const read = normalizeActions(raw);
    const actionsOn = read.status === "ready" && read.config.enabled;
    if (!actionsOn && !this.layoutIsActive()) return;
    this.emitFrame(streamEventFrame(event));
    if (!actionsOn) return;
    this.memory = { ...this.memory, postingIds: this.safePostingIds() };
    const decision = considerEvent(read.config, event, this.memory, this.queue, this.now());
    if (decision.type === "off") return;
    this.memory = decision.memory;
    this.queue = decision.queue;
    if (decision.type === "none") return;
    if (decision.type === "trip") {
      this.breaker = true;
      this.remember("", event.kind, "", "paused", true);
      this.chain = this.chain.then(async () => {
        try {
          await this.disable(raw, file);
        } finally {
          this.notify();
        }
      });
      this.deps.log.info("actions paused", { reason: "rate" });
      return;
    }
    for (const job of decision.jobs) {
      this.chain = this.chain.then(() => this.runJob(job, event)).catch((err) => {
        this.deps.log.error("action failed", { message: redactError(err) });
      });
    }
  }

  private remember(ruleId: string, kind: string, step: string, result: string, quiet = false): void {
    this.notes.push({ at: Date.now(), ruleId, kind, step, result });
    if (this.notes.length > 200) this.notes.splice(0, this.notes.length - 200);
    if (!quiet) this.notify();
  }

  private notify(): void {
    try {
      this.deps.onActivity?.();
    } catch (err) {
      this.deps.log.error("action update failed", { message: redactError(err) });
    }
  }

  private layoutIsActive(): boolean {
    if (!this.deps.layoutActive) return false;
    try {
      return this.deps.layoutActive() === true;
    } catch (err) {
      this.deps.log.error("layout check failed", { message: redactError(err) });
      return false;
    }
  }

  private emitFrame(frame: EventSocketFrame | null): void {
    if (!frame) return;
    try {
      this.deps.publish?.(frame);
    } catch (err) {
      this.deps.log.error("event publish failed", { message: redactError(err) });
    }
  }

  private safePostingIds(): string[] {
    try {
      return this.deps.postingIds().filter((item) => item.length > 0);
    } catch (err) {
      this.deps.log.error("action posters failed", { message: redactError(err) });
      return this.memory.postingIds;
    }
  }

  private async disable(raw: unknown, file: string): Promise<void> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const row = raw as { version?: unknown };
    if (typeof row.version === "number" && (!Number.isInteger(row.version) || row.version > ACTIONS_VERSION)) return;
    try {
      await writePrivateJson(file, { ...row, enabled: false });
    } catch (err) {
      this.deps.log.error("action pause failed", { message: redactError(err) });
    }
  }

  private async runJob(job: ActionJob, event: StreamEvent): Promise<void> {
    try {
      for (const step of job.steps) {
        try {
          await this.runStep(step, event);
        } catch (err) {
          this.deps.log.error("action failed", { message: redactError(err) });
        }
      }
    } finally {
      this.finish(job.id);
    }
  }

  private async runStep(step: ActionJob["steps"][number], event: StreamEvent): Promise<void> {
    if (step.type === "alert" && step.run === true) {
      const alert = alertEventFrame({
        id: `${step.id}:${event.id}`,
        eventId: event.id,
        title: step.title,
        user: event.actor.displayName,
        amount: event.amount?.display ?? "",
        text: event.text,
        durationMs: step.durationMs,
      });
      this.emitFrame(alert);
      this.remember(step.id, event.kind, "alert", step.path ? "show" : "text");
      if (step.path && this.deps.show) {
        await this.deps.show({
          path: step.path,
          volume: step.volume,
          durationMs: alert.alert.durationMs,
          title: alert.alert.title,
          user: alert.alert.user,
          amount: alert.alert.amount,
          text: alert.alert.text,
          placement: step.placement,
        });
      }
      return;
    }
    if (step.type === "chat" && step.run === true) {
      const result = await this.deps.post(step.text, step.platforms);
      const at = this.now();
      let posted = false;
      for (const one of result.results) {
        if (one.posted && one.sentText) {
          posted = true;
          this.memory = rememberSent(this.memory, one.platform, one.sentText, at);
        } else if (one.reason) {
          this.deps.log.info("action chat skipped", { platform: one.platform, reason: one.reason });
          this.remember("", event.kind, "chat", one.reason);
        }
      }
      if (posted) this.remember("", event.kind, "chat", "posted");
      return;
    }
    if (step.type === "webhook") {
      if (step.run !== true) {
        this.remember(step.id, event.kind, "webhook", "reason" in step ? step.reason : "skipped");
        return;
      }
      const send = this.deps.hook;
      if (!send) {
        this.remember(step.id, event.kind, "webhook", "unavailable");
        return;
      }
      const call = { url: step.url, method: step.method, body: step.body };
      void send(call).then(
        (result) => this.remember(step.id, event.kind, "webhook", result.code),
        () => this.remember(step.id, event.kind, "webhook", "failed"),
      );
      return;
    }
    if (step.type === "tts") {
      if (step.run !== true) return;
      this.deps.speak?.({ platform: event.platform, user: event.actor.displayName, text: step.text });
      this.remember(step.id, event.kind, "tts", "queued");
      return;
    }
    if (step.type !== "sound") return;
    if (step.run !== true) {
      this.deps.log.info("action sound skipped", { reason: "reason" in step ? step.reason : "skipped" });
      return;
    }
    if (!this.deps.play) {
      this.deps.log.info("action sound skipped", { reason: "unavailable" });
      return;
    }
    await this.deps.play({ path: step.path, volume: step.volume });
    this.remember("", event.kind, "sound", "played");
  }

  private finish(id: string): void {
    if (this.queue.running?.id === id) {
      const [next, ...rest] = this.queue.waiting;
      this.queue = { running: next ?? null, waiting: rest };
      return;
    }
    this.queue = { running: this.queue.running, waiting: this.queue.waiting.filter((job) => job.id !== id) };
  }
}
