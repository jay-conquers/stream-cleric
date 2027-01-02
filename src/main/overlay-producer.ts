import fs from "node:fs";
import path from "node:path";
import { brand, readBrandEnv } from "../shared/brand";
import type { BotEventFrame, BotStreamState } from "../shared/bot-events";
import {
  normalizeChatOverlayFile,
  projectChatOverlay,
  resolvePreset,
  type ChatOverlayFile,
  type ChatOverlayStyle,
  type OverlayLine,
} from "../shared/chat-overlay";
import type { LiveValueKey } from "../shared/live-snapshot";
import type { NormalizedChatMessage } from "../shared/platform/types";
import type { StreamEvent } from "../shared/stream-event";
import type { BadgeKind, ChatBadge, ChatMessage, Platform } from "../shared/types";
import type { Logger } from "./logger";

/**
 * The overlay process's end of the bot-to-overlay live-data bridge (Wave D).
 *
 * It connects to the bot's authenticated `GET /api/events` SSE feed, keeps the
 * rolling chat history in the desktop chat stage's `ChatMessage` shape, and
 * projects it with the shipped `projectChatOverlay` so overlay pages and
 * widgets receive exactly the lines the desktop producer would send.
 *
 * Configuration (the hosted bundle already supplies both):
 *
 * - `STREAMCLERIC_OVERLAY_BOT_URL` — the bot's base URL. Defaults to
 *   `http://127.0.0.1:<STREAMCLERIC_BOT_PORT | 4788>`, the same-machine
 *   loopback the tenant bundle already uses for the bot. A value may also be
 *   the full `/api/events` URL.
 * - `STREAMCLERIC_BOT_API_KEY` — the bot API key the overlay process inherits
 *   before the entrypoint scrubs the signer key and spawns the bot.
 *
 * No new wiring is required: with those two already present, the default is
 * the hosted tenant topology. A missing key leaves the producer inert (the
 * overlay degrades to its current empty state) rather than hammering a feed
 * it cannot authenticate. A dropped feed reconnects with backoff and keeps
 * serving the last known state.
 */

export const OVERLAY_BOT_URL_ENV = "OVERLAY_BOT_URL";
export const BOT_EVENTS_PATH = "/api/events";
const DEFAULT_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
const DEFAULT_MAX_MESSAGES = 200;

export interface OverlayProducerConfig {
  url: string;
  credential: string;
}

/** Resolve the feed endpoint and credential from the hosted env contract. */
export function overlayProducerConfig(env: NodeJS.ProcessEnv = process.env): OverlayProducerConfig {
  const configured = readBrandEnv(OVERLAY_BOT_URL_ENV, env)?.trim();
  const port = readBrandEnv("BOT_PORT", env)?.trim() || String(brand.portalPort);
  const base = configured || `http://127.0.0.1:${port}`;
  const credential = readBrandEnv("BOT_API_KEY", env)?.trim() ?? "";
  return { url: eventsUrl(base), credential };
}

/** The chat-overlay style file the tenant data directory holds, or the shipped default. */
export function readChatOverlayFile(dir: string): ChatOverlayFile {
  try {
    return normalizeChatOverlayFile(JSON.parse(fs.readFileSync(path.join(dir, "chat-overlay.json"), "utf8")));
  } catch {
    return normalizeChatOverlayFile(undefined);
  }
}

export interface OverlayProducerOptions {
  url: string;
  credential: string;
  log: Logger;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Resolve the style the overlay line projection uses. Defaults to the main preset. */
  style?: () => ChatOverlayStyle;
  maxMessages?: number;
  retryDelayMs?: (attempt: number) => number;
}

/** Build the producer the overlay process owns, using the hosted env and the data dir's chat style. */
export function createOverlayProducer(options: {
  dir: string;
  log: Logger;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): OverlayProducer {
  const config = overlayProducerConfig(options.env);
  return new OverlayProducer({
    url: config.url,
    credential: config.credential,
    log: options.log,
    fetchImpl: options.fetchImpl,
    style: () => resolvePreset(readChatOverlayFile(options.dir), "default"),
  });
}

export class OverlayProducer {
  private readonly messages: ChatMessage[] = [];
  private stream: BotStreamState | null = null;
  private readonly chatListeners = new Set<() => void>();
  private readonly streamListeners = new Set<() => void>();
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly style: () => ChatOverlayStyle;
  private readonly maxMessages: number;
  private readonly retryDelayMs: (attempt: number) => number;
  private readonly log: Logger;
  private readonly url: string;
  private readonly credential: string;
  private running = false;
  private attempt = 0;
  private abort: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: OverlayProducerOptions) {
    this.url = options.url;
    this.credential = options.credential;
    this.log = options.log;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.style = options.style ?? (() => resolvePreset(normalizeChatOverlayFile(undefined), "default"));
    this.maxMessages = Math.max(1, options.maxMessages ?? DEFAULT_MAX_MESSAGES);
    this.retryDelayMs = options.retryDelayMs ?? defaultRetryDelay;
  }

  /** Begin connecting. Safe to call more than once. */
  start(): void {
    if (this.running) return;
    if (!this.credential) {
      this.log.info("overlay bot feed not configured", { reason: "STREAMCLERIC_BOT_API_KEY is not set" });
      return;
    }
    this.running = true;
    void this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.abort?.abort();
    this.abort = null;
  }

  /** The rolling chat history in the desktop chat stage's shape. */
  recent(): ChatMessage[] {
    return this.messages.slice();
  }

  /**
   * Stream events for the widget host. The alert/event slice is not part of
   * this wave; a chat feed produces none, and empty is the real state.
   */
  recents(): StreamEvent[] {
    return [];
  }

  /** The lines the desktop chat stage would paint, at this instant. */
  lines(): OverlayLine[] {
    return projectChatOverlay(this.messages, this.style(), this.now());
  }

  /** The live-value map `liveValuesFor` would produce, limited to what the bot knows. */
  live(): Partial<Record<LiveValueKey, string>> {
    return streamLiveValues(this.stream);
  }

  onChat(listener: () => void): () => void {
    this.chatListeners.add(listener);
    return () => this.chatListeners.delete(listener);
  }

  onStream(listener: () => void): () => void {
    this.streamListeners.add(listener);
    return () => this.streamListeners.delete(listener);
  }

  /** One connection attempt. Returns when the feed drops or stops. */
  private async connect(): Promise<void> {
    if (!this.running) return;
    const controller = new AbortController();
    this.abort = controller;
    try {
      const response = await this.fetchImpl(this.url, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${this.credential}`,
        },
        signal: controller.signal,
      });
      if (!response.ok || !response.body) throw new Error(`feed answered HTTP ${response.status}`);
      this.attempt = 0;
      await this.read(response.body, controller.signal);
    } catch (err) {
      if (!this.running || controller.signal.aborted) return;
      this.log.warn("overlay bot feed disconnected", { message: err instanceof Error ? err.message : String(err) });
    } finally {
      if (this.abort === controller) this.abort = null;
    }
    if (!this.running) return;
    const delay = this.retryDelayMs(this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async read(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    const reader = body.getReader();
    const onAbort = (): void => {
      void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, "\n");
        let end = buffer.indexOf("\n\n");
        while (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          this.handleBlock(block);
          end = buffer.indexOf("\n\n");
        }
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      try {
        await reader.cancel();
      } catch {
        // The stream is already gone.
      }
    }
  }

  private handleBlock(block: string): void {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trimStart())
      .join("\n");
    if (!data) return;
    let frame: BotEventFrame;
    try {
      frame = JSON.parse(data) as BotEventFrame;
    } catch {
      return;
    }
    this.applyFrame(frame);
  }

  private applyFrame(frame: BotEventFrame): void {
    if (frame.type === "snapshot") {
      // A reconnect snapshot is authoritative: replace the rolling history
      // instead of appending, so already-seen lines cannot duplicate.
      this.replaceMessages(frame.messages);
      this.setStream(frame.stream ?? null);
      return;
    }
    if (frame.type === "chat") {
      if (this.messages.some((message) => message.id === frame.message.messageId)) return;
      this.messages.push(translateBotMessage(frame.message));
      if (this.messages.length > this.maxMessages) {
        this.messages.splice(0, this.messages.length - this.maxMessages);
      }
      this.emit(this.chatListeners);
      return;
    }
    if (frame.type === "stream") this.setStream(frame.state);
  }

  private replaceMessages(messages: readonly NormalizedChatMessage[]): void {
    const seen = new Set<string>();
    const next: ChatMessage[] = [];
    for (const message of messages) {
      if (!message.messageId || seen.has(message.messageId)) continue;
      seen.add(message.messageId);
      next.push(translateBotMessage(message));
    }
    this.messages.splice(0, this.messages.length, ...next.slice(-this.maxMessages));
    this.emit(this.chatListeners);
  }

  private setStream(state: BotStreamState | null): void {
    const next = state ? JSON.stringify(state) : "";
    const previous = this.stream ? JSON.stringify(this.stream) : "";
    if (next === previous) return;
    this.stream = state;
    this.emit(this.streamListeners);
  }

  private emit(listeners: Set<() => void>): void {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // A page or widget must never be able to break the feed client.
      }
    }
  }
}

/** Bot frames are the bot's own message shape; this is the one translation point. */
export function translateBotMessage(message: NormalizedChatMessage): ChatMessage {
  const badges: ChatBadge[] = message.user.badges.map((badge) => ({
    kind: badgeKind(badge.id),
    label: badge.label,
  }));
  return {
    id: message.messageId,
    platform: platformOf(message.platform),
    channel: message.channelId,
    username: message.user.login,
    displayName: message.user.displayName || message.user.login,
    ...(message.user.id ? { authorId: message.user.id } : {}),
    // The bot's normalized line carries no author color. projectChatOverlay
    // falls back to the style's name color, as it does for a malformed color.
    color: "",
    badges,
    segments: [{ type: "text", text: message.text }],
    plainText: message.text,
    timestamp: message.publishedAt,
    kind: "chat",
    ...(message.replyLogin ? { replyLogin: message.replyLogin } : {}),
  };
}

/** The live-values shape, without inventing viewers, uptime, or platform fields. */
export function streamLiveValues(state: BotStreamState | null): Partial<Record<LiveValueKey, string>> {
  const values: Partial<Record<LiveValueKey, string>> = {};
  if (!state) return values;
  const platform = state.platform;
  const put = (key: string, value: string | undefined): void => {
    if (value !== undefined) values[key as LiveValueKey] = value;
  };
  if (state.live !== undefined) {
    const live = state.live ? "true" : "false";
    put(`${platform}.live`, live);
    put("live", live);
  }
  if (state.title) {
    put(`${platform}.title`, state.title);
    if (state.live === true) put("title", state.title);
  }
  if (state.category && platform !== "youtube") {
    put(`${platform}.game`, state.category);
    if (state.live === true) put("game", state.category);
  }
  if (state.viewers !== undefined) {
    put(`${platform}.viewers`, String(state.viewers));
    if (state.live === true) put("viewers", String(state.viewers));
  }
  return values;
}

function eventsUrl(base: string): string {
  try {
    const url = new URL(base);
    if (!url.pathname.endsWith(BOT_EVENTS_PATH)) {
      url.pathname = `${url.pathname.replace(/\/+$/, "")}${BOT_EVENTS_PATH}`;
    }
    return url.toString();
  } catch {
    return base;
  }
}

function defaultRetryDelay(attempt: number): number {
  return Math.min(MAX_RECONNECT_MS, DEFAULT_RECONNECT_MS * 2 ** Math.max(0, attempt));
}

function platformOf(value: string): Platform {
  return value === "youtube" || value === "kick" || value === "rumble" ? value : "twitch";
}

function badgeKind(id: string): BadgeKind {
  if (id === "broadcaster" || id === "owner") return "broadcaster";
  if (id === "moderator" || id === "mod") return "mod";
  if (id === "vip") return "vip";
  if (id === "subscriber" || id === "founder" || id === "member") return "sub";
  return "other";
}
