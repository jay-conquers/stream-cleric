/**
 * Plays a Twitch clip on /overlay for !so and for an incoming raid.
 * The signed file address stays in this process. The page asks for /overlay/shoutout-clip/<id>.
 */

import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBodyBuffer } from "./http-body";
import { Readable } from "node:stream";
import path from "node:path";
import { scrubPublicText } from "../shared/event-frame";
import { readOverlayAudio } from "./overlay-audio";
import { defaultConfigGuard, type ConfigGuard } from "../shared/config-guard";
import { writePrivateJson } from "../shared/private-file";
import { redactError } from "../shared/redact";
import type { ChatMessage } from "../shared/types";
import {
  CLIP_ALL_TIME_COUNT,
  CLIP_MONTH_COUNT,
  CLIP_MONTH_MS,
  TWITCH_CLIP_GQL,
  TWITCH_WEB_CLIENT_ID,
  chooseClipPlayer,
  clipCatalogQuery,
  clipListFresh,
  clipPlaybackQuery,
  parseClipCatalog,
  parseClipPlayback,
  parseHelixClips,
  signedClipUrl,
  type TwitchClip,
} from "../shared/shoutout-clip";
import {
  canStopClip,
  FOLLOW_SCOPE_MESSAGE,
  FOLLOW_UNKNOWN_MESSAGE,
  shoutoutFollowDecision,
  shoutoutGate,
  emptyClipQueue,
  finishPlaying,
  mergeClips,
  normalizeShoutoutClips,
  offerClip,
  parseShoutoutCommand,
  parseViewerCount,
  raidClipAllowed,
  selectClip,
  stopQueue,
  takeNextClip,
  type ClipQueueState,
  type ClipTicket,
  type FollowCheck,
  type ClipPlacement,
  type ShoutoutClipSettings,
  type ShoutoutClipState,
} from "../shared/shoutout-play";
import type { ShoutoutAudience } from "../shared/bot-model";
import type { PresentationLock } from "../shared/presentation-lock";
import { mediaTicketAllowed, sendMediaRefusal } from "./overlay-documents";
import type { OverlayServer } from "./server";

const NEWER = "Shoutout clips were saved by a newer Stream Cleric. They were left unchanged.";
const PREFIX = "/overlay/shoutout-clip/";
const DONE = "/overlay/shoutout-clip/done";

interface Catalog {
  at: number;
  displayName: string;
  login: string;
  clips: TwitchClip[];
}

interface HeldMedia {
  url: string;
  expiresAt: number;
}

interface ClipHelix {
  getUser(login: string): Promise<{ id: string; login: string; displayName: string } | null>;
  listClips(broadcasterId: string, first: number, startedAt?: string): Promise<unknown>;
}

export function shoutoutClipFile(dir: string): string {
  return path.join(dir, "shoutout-clips.json");
}

export class ShoutoutClips {
  private settings: ShoutoutClipSettings;
  private queue: ClipQueueState = emptyClipQueue();
  private readonly cache = new Map<string, Catalog>();
  private readonly lastPlayed = new Map<string, string>();
  private readonly media = new Map<string, HeldMedia>();
  private readonly doneWaiters = new Map<string, () => void>();
  private readonly seen = new Set<string>();
  private raidTimers: ReturnType<typeof setTimeout>[] = [];
  private pumping = false;
  private generation = 0;
  private clipLockHeld = false;

  constructor(
    private readonly deps: {
      dir: () => string;
      files?: ConfigGuard;
      helix: ClipHelix;
      server: OverlayServer;
      log: { info: (message: string, extra?: Record<string, unknown>) => void };
      fetchImpl?: typeof fetch;
      audience: () => ShoutoutAudience;
      follows: (userId: string) => Promise<FollowCheck>;
      raidDelaySec: () => number;
      expectRaidSpeech: () => boolean;
      speechLock: () => PresentationLock | null;
    },
  ) {
    this.settings = this.read();
    const server = deps.server;
    server.registerPrefix("GET", PREFIX, (req, res, url) => {
      // W3.4: hosted mode requires the page's `doc` credential before any media
      // lookup; a refusal is identical whether or not the id exists. The `done`
      // POST side door below keeps its own separate alerts-ticket check.
      if (!mediaTicketAllowed(server.overlayAuth, url)) {
        sendMediaRefusal(res);
        return;
      }
      void this.serve(req, res, url.pathname.slice(PREFIX.length));
    });
    server.registerRoute("POST", DONE, async (req, res) => {
      if (!server.checkSideDoor(req, "alerts")) {
        res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      const body = await readBody(req);
      const id = body && typeof body === "object" ? (body as { id?: unknown }).id : "";
      if (typeof id === "string") this.noteDone(id);
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
    });
    server.onSocketOpen((pathname, info) => {
      if (pathname !== "/ws/alerts") return;
      server.sendTo(info.id, { type: "shoutout-look", ...this.look() });
    });
  }

  state(): ShoutoutClipState {
    const guard = this.deps.files ?? defaultConfigGuard;
    return { ...this.settings, volume: readOverlayAudio(this.deps.dir(), guard).shoutouts };
  }

  async save(patch: unknown): Promise<ShoutoutClipState> {
    const file = shoutoutClipFile(this.deps.dir());
    const guard = this.deps.files ?? defaultConfigGuard;
    const current = guard.readUserJson(file, { using: "the default shoutout clips" });
    if (current.kind === "blocked" || current.kind === "corrupt") throw new Error(current.notice);
    if (current.kind === "ok" && newer(current.value)) throw new Error(NEWER);
    const next = normalizeShoutoutClips({ ...this.settings, ...(patch && typeof patch === "object" ? patch : {}) });
    const previous = this.settings;
    this.settings = next;
    await writePrivateJson(file, next).catch((err: unknown) => {
      this.settings = previous;
      return Promise.reject(err);
    });
    guard.markReplaced(file);
    this.deps.server.broadcast({ type: "shoutout-look", ...this.look() }, "/ws/alerts");
    return this.state();
  }

  offer(message: ChatMessage): void {
    if (message.platform !== "twitch" || message.deleted) return;
    if (message.id && this.seen.has(message.id)) return;
    if (message.id) this.remember(message.id);
    const roles = message.badges.map((badge) => badge.kind);
    if (!message.noticeKind) {
      const command = parseShoutoutCommand(message.plainText, message.replyLogin ?? "");
      if (command.kind === "stop") {
        if (canStopClip(roles)) this.stop();
        return;
      }
      if (command.kind !== "play") return;
      const requester = message.username.toLowerCase();
      const gate = shoutoutGate(roles, this.deps.audience());
      if (gate === "allow") {
        this.enqueue({
          login: command.login,
          displayName: command.login,
          source: "command",
          ...(requester ? { requester } : {}),
          viewers: 0,
          expectSpeech: false,
        });
      } else if (gate === "follow") {
        void this.enqueueIfFollower(message.authorId ?? "", command.login, requester);
      }
      return;
    }
    const viewers = parseViewerCount(message.amount);
    if (!raidClipAllowed({
      platform: message.platform,
      noticeId: message.noticeId ?? "",
      enabled: this.settings.raidEnabled,
      minViewers: this.settings.raidMinViewers,
      viewers,
    })) return;
    const login = message.username.toLowerCase();
    const delay = Math.max(0, this.deps.raidDelaySec()) * 1000;
    const expectSpeech = this.deps.expectRaidSpeech();
    const timer = setTimeout(() => {
      this.raidTimers = this.raidTimers.filter((item) => item !== timer);
      this.enqueue({
        login,
        displayName: message.displayName || login,
        source: "raid",
        viewers,
        expectSpeech,
      });
    }, delay);
    timer.unref?.();
    this.raidTimers.push(timer);
  }

  test(login: string): { ok: boolean; message: string } {
    const command = parseShoutoutCommand(`!so ${login}`);
    if (command.kind !== "play") return { ok: false, message: "Enter a channel name." };
    if (this.deps.server.clientCount("/ws/alerts") === 0) {
      return { ok: false, message: "Open the overlay page first. The clip plays there." };
    }
    return this.enqueue({
      login: command.login,
      displayName: command.login,
      source: "test",
      viewers: 0,
      expectSpeech: false,
    });
  }

  stop(): void {
    this.generation += 1;
    for (const timer of this.raidTimers) clearTimeout(timer);
    this.raidTimers = [];
    this.queue = stopQueue(this.queue);
    this.deps.speechLock()?.cancelClipWaits();
    this.releaseSpeechHold();
    for (const done of this.doneWaiters.values()) done();
    this.doneWaiters.clear();
    this.media.clear();
    this.deps.server.broadcast({ type: "shoutout-stop" }, "/ws/alerts");
  }

  private async enqueueIfFollower(userId: string, login: string, requester: string): Promise<void> {
    const generation = this.generation;
    const status = userId ? await this.deps.follows(userId) : "unknown";
    if (generation !== this.generation) return;
    const decision = shoutoutFollowDecision(status);
    if (decision === "allow") {
      this.enqueue({ login, displayName: login, source: "command", ...(requester ? { requester } : {}), viewers: 0, expectSpeech: false });
      return;
    }
    if (decision === "report-scope") this.deps.log.info("shoutout follow check", { message: FOLLOW_SCOPE_MESSAGE });
    else if (decision === "report-unknown") this.deps.log.info("shoutout follow check", { message: FOLLOW_UNKNOWN_MESSAGE });
  }

  private enqueue(input: Omit<ClipTicket, "id" | "queuedAt">): { ok: boolean; message: string } {
    const result = offerClip(
      this.queue,
      { ...input, id: randomBytes(8).toString("hex"), queuedAt: Date.now() },
      this.settings.cooldownSec,
      Date.now(),
    );
    this.queue = result.state;
    if (result.accepted) void this.pump();
    return { ok: result.accepted, message: queueMessage(result.reason, input.login) };
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    const generation = this.generation;
    try {
      while (generation === this.generation) {
        const next = takeNextClip(this.queue, Date.now());
        this.queue = next.state;
        if (!next.ticket) break;
        await this.playOne(next.ticket, generation);
      }
    } finally {
      this.pumping = false;
      if (generation === this.generation && this.queue.waiting.length > 0) void this.pump();
    }
  }

  private async playOne(ticket: ClipTicket, generation: number): Promise<void> {
    try {
      if (this.deps.server.clientCount("/ws/alerts") === 0) {
        this.deps.log.info("shoutout clip skipped", { login: ticket.login, source: ticket.source, reason: "no overlay" });
        return;
      }
      const catalog = await this.catalog(ticket.login);
      if (generation !== this.generation) return;
      if (!catalog || catalog.clips.length === 0) {
        this.deps.log.info("shoutout clip skipped", { login: ticket.login, source: ticket.source, reason: catalog ? "no clips" : "unknown channel" });
        return;
      }
      const chosen = selectClip(
        catalog.clips,
        { choice: this.settings.choice, maxSeconds: this.settings.maxSeconds, lastId: this.lastPlayed.get(ticket.login) },
        Math.random,
      );
      if (!chosen) {
        this.deps.log.info("shoutout clip skipped", { login: ticket.login, source: ticket.source, reason: "no clip matched" });
        return;
      }
      const signed = this.settings.player === "clean" ? await this.signedUrl(chosen.id) : null;
      if (generation !== this.generation) return;
      const choice = chooseClipPlayer({ preference: this.settings.player, slug: chosen.id, signedUrl: signed });
      if (choice.mode === "none") return;
      const gate = await this.waitForSpeech(ticket.source === "raid", generation);
      if (gate === "stop" || generation !== this.generation) return;
      const mediaId = randomBytes(16).toString("hex");
      if (choice.mode === "video" && signed) {
        this.media.set(mediaId, { url: signed, expiresAt: Date.now() + chosen.durationSec * 1000 + 120_000 });
      }
      const durationMs = Math.min(600_000, Math.max(1_000, Math.round(chosen.durationSec * 1000)));
      const look = this.look();
      this.deps.server.broadcast({
        type: "shoutout-play",
        id: mediaId,
        mode: choice.mode,
        slug: choice.slug,
        durationMs,
        displayName: scrubPublicText(catalog.displayName || ticket.displayName, 40),
        login: scrubPublicText(catalog.login || ticket.login, 25),
        title: scrubPublicText(chosen.title, 140),
        volume: look.volume,
        normalize: look.normalize,
        placement: look.placement,
        expectSpeech: ticket.expectSpeech,
      }, "/ws/alerts");
      this.lastPlayed.set(ticket.login, chosen.id);
      this.deps.log.info("shoutout clip", {
        login: ticket.login,
        slug: chosen.id,
        mode: choice.mode,
        source: ticket.source,
        ...(ticket.requester ? { requester: ticket.requester } : {}),
      });
      await this.waitDone(mediaId, durationMs + 180_000);
      this.media.delete(mediaId);
    } catch (err) {
      this.deps.log.info("shoutout clip failed", { login: ticket.login, source: ticket.source, message: redactError(err) });
    } finally {
      this.releaseSpeechHold();
      if (generation === this.generation) this.queue = finishPlaying(this.queue);
    }
  }

  /**
   * Stay off /overlay while speech or an alert is using the shared lock.
   * A raid clip also waits for the raid alert queued with this raid.
   * A stall, a stop, or no lock still returns so the clip is not pinned.
   */
  private async waitForSpeech(raid: boolean, generation: number): Promise<"clear" | "timeout" | "stop"> {
    const lock = this.deps.speechLock();
    if (!lock) return "timeout";
    const result = await lock.waitForClip({ raid });
    if (generation !== this.generation || result === "cancelled") {
      if (result === "clear" && lock.holder() === "clip") lock.release();
      return "stop";
    }
    this.clipLockHeld = result === "clear";
    return result;
  }

  private releaseSpeechHold(): void {
    if (!this.clipLockHeld) return;
    this.clipLockHeld = false;
    const lock = this.deps.speechLock();
    if (lock?.holder() === "clip") lock.release();
  }

  private async catalog(login: string): Promise<Catalog | null> {
    const key = login.toLowerCase();
    const cached = this.cache.get(key);
    if (cached && clipListFresh(cached.at, Date.now())) return cached;
    try {
      const user = await this.deps.helix.getUser(key);
      if (!user) return null;
      const month = new Date(Date.now() - CLIP_MONTH_MS).toISOString();
      const [all, recent] = await Promise.all([
        this.deps.helix.listClips(user.id, CLIP_ALL_TIME_COUNT),
        this.deps.helix.listClips(user.id, CLIP_MONTH_COUNT, month),
      ]);
      return this.rememberCatalog(user.login || key, user.displayName || user.login || key, mergeClips(parseHelixClips(all), parseHelixClips(recent)));
    } catch (err) {
      this.deps.log.info("shoutout clip list via helix failed", { message: redactError(err) });
      return this.catalogFromSite(key);
    }
  }

  private async catalogFromSite(login: string): Promise<Catalog | null> {
    const [all, month] = await Promise.all([
      this.postClip(clipCatalogQuery(login, "ALL_TIME", CLIP_ALL_TIME_COUNT)),
      this.postClip(clipCatalogQuery(login, "LAST_MONTH", CLIP_MONTH_COUNT)),
    ]);
    const first = parseClipCatalog(all);
    if (!first) return null;
    const second = parseClipCatalog(month);
    return this.rememberCatalog(first.login || login, first.displayName || login, mergeClips(first.clips, second?.clips ?? []));
  }

  private rememberCatalog(login: string, displayName: string, clips: TwitchClip[]): Catalog {
    const row = { at: Date.now(), login: login.toLowerCase(), displayName, clips };
    this.cache.set(row.login, row);
    return row;
  }

  private async signedUrl(slug: string): Promise<string | null> {
    try {
      const access = parseClipPlayback(await this.postClip(clipPlaybackQuery(slug)));
      if (!access) return null;
      return signedClipUrl(access.sourceURL, access.signature, access.value);
    } catch (err) {
      this.deps.log.info("shoutout clip file lookup failed", { message: redactError(err) });
      return null;
    }
  }

  private async postClip(body: unknown): Promise<unknown> {
    const response = await (this.deps.fetchImpl ?? fetch)(TWITCH_CLIP_GQL, {
      method: "POST",
      headers: { "Client-Id": TWITCH_WEB_CLIENT_ID, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Twitch clip lookup returned HTTP ${response.status}.`);
    return response.json();
  }

  private waitDone(id: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.doneWaiters.delete(id);
        resolve();
      }, timeoutMs);
      timer.unref?.();
      this.doneWaiters.set(id, () => {
        clearTimeout(timer);
        this.doneWaiters.delete(id);
        resolve();
      });
    });
  }

  private noteDone(id: string): void {
    this.doneWaiters.get(id)?.();
  }

  private async serve(req: IncomingMessage, res: ServerResponse, rawId: string): Promise<void> {
    const id = /^[a-f0-9]{32}$/.test(rawId) ? rawId : "";
    const held = id ? this.media.get(id) : undefined;
    if (!held || held.expiresAt <= Date.now()) {
      if (id) this.media.delete(id);
      res.writeHead(404, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    const range = typeof req.headers.range === "string" ? req.headers.range : "";
    let upstream: Response;
    try {
      upstream = await (this.deps.fetchImpl ?? fetch)(held.url, { headers: range ? { Range: range } : {} });
    } catch {
      res.writeHead(502, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    if (upstream.status >= 400 || !upstream.body) {
      res.writeHead(502, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    const type = upstream.headers.get("content-type") ?? "";
    const headers: Record<string, string> = {
      "Content-Type": type.startsWith("video/") ? type : "video/mp4",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "bytes",
    };
    const length = upstream.headers.get("content-length");
    const contentRange = upstream.headers.get("content-range");
    if (length) headers["Content-Length"] = length;
    if (contentRange) headers["Content-Range"] = contentRange;
    res.writeHead(upstream.status, headers);
    Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream).pipe(res);
  }

  private look(): { volume: number; normalize: boolean; placement: ClipPlacement } {
    const guard = this.deps.files ?? defaultConfigGuard;
    return {
      volume: readOverlayAudio(this.deps.dir(), guard).shoutouts,
      normalize: this.settings.normalizeLoudness,
      placement: this.settings.placement,
    };
  }

  private read(): ShoutoutClipSettings {
    const guard = this.deps.files ?? defaultConfigGuard;
    const read = guard.readUserJson(shoutoutClipFile(this.deps.dir()), { using: "the default shoutout clips" });
    if (read.kind !== "ok" || newer(read.value)) return normalizeShoutoutClips(null);
    return normalizeShoutoutClips(read.value);
  }

  private remember(id: string): void {
    this.seen.add(id);
    if (this.seen.size > 200) {
      const first = this.seen.values().next().value;
      if (first) this.seen.delete(first);
    }
  }
}

function queueMessage(reason: "queued" | "duplicate" | "full" | "cooldown", login: string): string {
  if (reason === "queued") return `Queued a clip for ${login}.`;
  if (reason === "duplicate") return `${login} is already queued.`;
  if (reason === "full") return "Five clips are already waiting.";
  return "That channel is on cooldown.";
}

function newer(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || !("version" in raw)) return false;
  const version = (raw as { version?: unknown }).version;
  return typeof version !== "number" || !Number.isInteger(version) || version > 1;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const body = await readBodyBuffer(req, 4096);
  if (!body) return null;
  try {
    return JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    return null;
  }
}
