/**
 * The Rumble polling service. Rumble's Live Stream API is a polled window,
 * not a stream: every response repeats the most recent 50 followers, subs,
 * gifts, chat messages, and rants. This service turns that window into a
 * feed — each item is emitted once, the first poll after start only seeds
 * the seen-sets (yesterday's follows must not fire alerts at launch), and
 * the cadence stays conservative because Rumble publishes no rate limit:
 * ~10 s while live, a minute while offline, backing off on errors.
 *
 * The API URL is a secret (it embeds the stream key). It is used as the
 * fetch target and nothing else — never logged, never put in a status line.
 * Redirects are not followed automatically: a Location off rumble.com would
 * send this request, query key and all, to that host. At most two hops are
 * followed, and only when each target is https on rumble.com or a subdomain.
 * Anything else is a failed poll. The body is capped (see RUMBLE_RESPONSE_MAX_BYTES)
 * before it is parsed. Each hop has a deadline (see RUMBLE_FETCH_TIMEOUT_MS):
 * a response that never finishes is a failed poll, not a stuck poller.
 */

import { readCappedResponse } from "../capped-response";
import {
  eventFromRumbleFollow,
  eventFromRumbleGift,
  eventFromRumbleRant,
  eventFromRumbleSub,
  type StreamEvent,
} from "../stream-event";
import type { ChatMessage, ConnectionSide } from "../types";
import { parseRumblePayload, rumbleApiUrlError, type RumblePayload } from "./api";
import { rumbleChatKey, rumbleChatMessage, rumbleRantKey, rumbleRantMessage } from "./chat";

export const RUMBLE_LIVE_POLL_MS = 10_000;
export const RUMBLE_OFFLINE_POLL_MS = 60_000;
export const RUMBLE_ERROR_BASE_MS = 30_000;
export const RUMBLE_ERROR_MAX_MS = 300_000;

/**
 * One hop (request plus body read) may take at most this long. Without a
 * deadline a connection that never finishes would hold the poller's
 * in-flight flag forever and Rumble would silently stop polling.
 */
export const RUMBLE_FETCH_TIMEOUT_MS = 15_000;

/** A cycle that finds a poll already in flight retries this soon, not a full cadence later. */
export const RUMBLE_RETRY_MS = 1_000;

/** A livestream window is a few kilobytes. Same ceiling RemoteBot uses for a snapshot. */
export const RUMBLE_RESPONSE_MAX_BYTES = 4 * 1024 * 1024;

/** Followed by hand. The response after this many hops must be the body, not another redirect. */
const RUMBLE_REDIRECT_LIMIT = 2;

export interface RumbleSnapshot {
  /** A poll has succeeded at least once, so live is a fact, not a guess. */
  liveKnown: boolean;
  live: boolean;
  title: string;
  /** Primary category title. */
  category: string;
  viewers: number | null;
  /** Epoch ms the current livestream started, when live. */
  startedAt: number | null;
  /** The account's follower total from the latest successful poll. */
  followers: number | null;
}

export interface RumblePollDeps {
  /** The saved API URL, or "" when the user has not pasted one. Read fresh each cycle. */
  apiUrl: () => string;
  fetchImpl?: typeof fetch;
  /** Per-hop fetch deadline. Injectable so tests do not wait out the real one. */
  fetchTimeoutMs?: number;
  onChat: (message: ChatMessage) => void;
  onEvent: (event: StreamEvent) => void;
  onStatus: (state: ConnectionSide["state"], detail: string) => void;
  onSnapshot: (snapshot: RumbleSnapshot) => void;
  log?: (level: "info" | "warn" | "error", message: string) => void;
}

const CHAT_SEEN_CAP = 2_000;
const EVENT_SEEN_CAP = 500;

class SeenSet {
  private readonly seen = new Set<string>();
  constructor(private readonly cap: number) {}

  /** True the first time a key arrives. Oldest keys fall off past the cap. */
  claim(key: string): boolean {
    if (!key || this.seen.has(key)) return false;
    this.seen.add(key);
    while (this.seen.size > this.cap) {
      const oldest = this.seen.values().next().value;
      if (typeof oldest !== "string") break;
      this.seen.delete(oldest);
    }
    return true;
  }

  /** Record keys without claiming them, for the first-poll seed. */
  seed(keys: readonly string[]): void {
    for (const key of keys) if (key) this.seen.add(key);
    while (this.seen.size > this.cap) {
      const oldest = this.seen.values().next().value;
      if (typeof oldest !== "string") break;
      this.seen.delete(oldest);
    }
  }
}

export class RumblePoller {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private running = false;
  private inFlight = false;
  private inFlightFetch: AbortController | null = null;
  private errors = 0;
  private seeded = false;
  /** True when the next seed follows a stop: that window is stale, so its chat is seeded silently too. */
  private silentSeed = false;
  private lastStatus = "";
  private snap: RumbleSnapshot = { liveKnown: false, live: false, title: "", category: "", viewers: null, startedAt: null, followers: null };
  private readonly chatSeen = new SeenSet(CHAT_SEEN_CAP);
  private readonly rantSeen = new SeenSet(CHAT_SEEN_CAP);
  private readonly followSeen = new SeenSet(EVENT_SEEN_CAP);
  private readonly subSeen = new SeenSet(EVENT_SEEN_CAP);
  private readonly giftSeen = new SeenSet(EVENT_SEEN_CAP);

  constructor(private readonly deps: RumblePollDeps) {}

  snapshot(): RumbleSnapshot {
    return { ...this.snap };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.generation++;
    // A start after a stop is a re-enable: the window kept moving while
    // Rumble was off, so the next poll must seed again instead of firing
    // everything that accumulated as fresh alerts and chat.
    this.silentSeed = this.seeded;
    this.seeded = false;
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    this.generation++;
    this.inFlightFetch?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** The saved URL or the enable switch changed: forget the seed and poll now. */
  restart(): void {
    this.seeded = false;
    this.errors = 0;
    this.snap = { liveKnown: false, live: false, title: "", category: "", viewers: null, startedAt: null, followers: null };
    if (!this.running) return;
    this.generation++;
    this.inFlightFetch?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.schedule(0);
  }

  private schedule(delay: number): void {
    if (!this.running) return;
    const generation = this.generation;
    this.timer = setTimeout(() => {
      if (!this.running || generation !== this.generation) return;
      void this.cycle(generation);
    }, delay);
    if (typeof this.timer === "object" && "unref" in this.timer) this.timer.unref();
  }

  private async cycle(generation: number): Promise<void> {
    const delay = await this.pollOnce();
    if (!this.running || generation !== this.generation) return;
    this.schedule(delay);
  }

  /** One poll. Returns the delay before the next one. Public for tests. */
  async pollOnce(): Promise<number> {
    if (this.inFlight) return RUMBLE_RETRY_MS;
    const url = this.deps.apiUrl().trim();
    if (!url || rumbleApiUrlError(url)) {
      this.setStatus("idle", "Paste your Rumble Live Stream API URL in Settings.");
      return RUMBLE_OFFLINE_POLL_MS;
    }
    // A stop()/restart() during the fetch bumps the generation (and aborts
    // the fetch). A payload that still lands afterwards belongs to the old
    // state — a disabled poller or a replaced URL — and is dropped whole:
    // no snapshot, status, chat, or events from it.
    const generation = this.generation;
    const controller = new AbortController();
    this.inFlight = true;
    this.inFlightFetch = controller;
    try {
      const fetchImpl = this.deps.fetchImpl ?? fetch;
      const payload = parseRumblePayload(await fetchRumbleJson(url, fetchImpl, controller.signal, this.deps.fetchTimeoutMs ?? RUMBLE_FETCH_TIMEOUT_MS));
      if (generation !== this.generation) return RUMBLE_RETRY_MS;
      if (!payload) throw new Error("unreadable response");
      this.errors = 0;
      this.apply(payload);
      return this.snap.live ? RUMBLE_LIVE_POLL_MS : RUMBLE_OFFLINE_POLL_MS;
    } catch {
      if (generation !== this.generation) return RUMBLE_RETRY_MS;
      // The error object is dropped on purpose. A fetch failure or a Location
      // header can quote the secret URL, and the lines below are the only
      // record of a poll failure.
      this.errors++;
      this.setStatus("error", "Rumble check failed. Retrying — check the API URL in Settings if this keeps up.");
      this.deps.log?.("warn", "Rumble poll failed.");
      return Math.min(RUMBLE_ERROR_MAX_MS, RUMBLE_ERROR_BASE_MS * 2 ** Math.min(this.errors - 1, 4));
    } finally {
      if (this.inFlightFetch === controller) this.inFlightFetch = null;
      this.inFlight = false;
    }
  }

  private setStatus(state: ConnectionSide["state"], detail: string): void {
    const key = `${state}|${detail}`;
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    this.deps.onStatus(state, detail);
  }

  private apply(payload: RumblePayload): void {
    const channel = payload.userId;
    const stream = payload.livestream;
    const live = stream?.isLive === true;
    const startedAt = live && stream ? Date.parse(stream.createdOn) : Number.NaN;
    this.snap = {
      liveKnown: true,
      live,
      title: stream?.title ?? "",
      category: stream?.category ?? "",
      viewers: live && stream ? stream.watchingNow : null,
      startedAt: Number.isFinite(startedAt) ? startedAt : null,
      followers: payload.followerTotal,
    };
    this.deps.onSnapshot(this.snapshot());
    this.setStatus(live ? "live" : "connected", live ? "Live on Rumble." : "Connected to Rumble. Not live right now.");

    const first = !this.seeded;
    this.seeded = true;
    const silent = first && this.silentSeed;
    this.silentSeed = false;

    // Follows, subs, and gifts: alerts only for items first seen after the seed.
    const followKeys = payload.follows.map((item) => `${item.username.toLowerCase()}:${item.followedOn}`);
    const subKeys = payload.subs.map((item) => `${item.username.toLowerCase()}:${item.subscribedOn}`);
    // Gifted subs carry no timestamp. The key is buyer + video + size; a repeat
    // purchase of the same size on the same video is indistinguishable and is
    // the one case this can miss.
    const giftKeys = payload.gifts.map((item) => `${item.purchasedBy.toLowerCase()}:${item.videoId}:${item.totalGifts}`);
    if (first) {
      this.followSeen.seed(followKeys);
      this.subSeen.seed(subKeys);
      this.giftSeen.seed(giftKeys);
    } else {
      payload.follows.forEach((item, index) => {
        if (!this.followSeen.claim(followKeys[index] ?? "")) return;
        const event = eventFromRumbleFollow({
          sourceId: followKeys[index],
          channel,
          at: item.at,
          actor: { login: item.username, displayName: item.username },
        });
        if (event) this.deps.onEvent(event);
      });
      payload.subs.forEach((item, index) => {
        if (!this.subSeen.claim(subKeys[index] ?? "")) return;
        const event = eventFromRumbleSub({
          sourceId: subKeys[index],
          channel,
          at: item.at,
          actor: { login: item.username, displayName: item.username },
          amountCents: item.amountCents,
        });
        if (event) this.deps.onEvent(event);
      });
      payload.gifts.forEach((item, index) => {
        if (!this.giftSeen.claim(giftKeys[index] ?? "")) return;
        const event = eventFromRumbleGift({
          sourceId: giftKeys[index],
          channel,
          at: Date.now(),
          actor: { login: item.purchasedBy, displayName: item.purchasedBy },
          count: item.totalGifts,
        });
        if (event) this.deps.onEvent(event);
      });
    }

    if (!stream) return;

    // Rants are paid chat: they appear in the feed as superchat lines and,
    // when new, fire the rant alert event. A rant can also show up in the
    // plain message window; the chat pass below skips those copies.
    const rantKeys = new Set(stream.rants.map((item) => rumbleChatKey(item)));
    if (silent) {
      // Re-enable seed: mark the whole window seen without showing it. The
      // lines are hours old by now; the launch seed shows its window
      // because that chat is current, this one is not.
      this.rantSeen.seed(stream.rants.map((item) => rumbleRantKey(item)));
      this.chatSeen.seed([...stream.chat.map((item) => rumbleChatKey(item)), ...rantKeys]);
      return;
    }
    const freshRants = stream.rants.filter((item) => this.rantSeen.claim(rumbleRantKey(item)));
    if (!first) {
      for (const rant of freshRants) {
        const event = eventFromRumbleRant({
          sourceId: rumbleRantKey(rant),
          channel,
          at: rant.at,
          text: rant.text,
          actor: { login: rant.username, displayName: rant.username },
          amountCents: rant.amountCents,
        });
        if (event) this.deps.onEvent(event);
      }
    }

    const freshChat = stream.chat.filter((item) => !rantKeys.has(rumbleChatKey(item)) && this.chatSeen.claim(rumbleChatKey(item)));
    const freshLines = [
      ...freshRants.map((rant) => rumbleRantMessage(rant, channel)),
      ...freshChat.map((item) => rumbleChatMessage(item, channel)),
    ].sort((a, b) => a.timestamp - b.timestamp);
    for (const line of freshLines) this.deps.onChat(line);
  }
}

/**
 * GET the API URL with redirects handled here. Each hop must be https on
 * rumble.com or a subdomain (`api.rumble.com`, not `rumble.com.evil.example`
 * and not `not-rumble.com`). The next request uses only that Location, so
 * the secret query is not copied onto it.
 */
async function fetchRumbleJson(url: string, fetchImpl: typeof fetch, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
  let current = url;
  for (let followed = 0; followed <= RUMBLE_REDIRECT_LIMIT; followed += 1) {
    // Each hop gets its own deadline, covering the request and the body
    // read, and the caller's signal (stop/restart) aborts the hop too.
    const hop = new AbortController();
    const deadline = setTimeout(() => hop.abort(), timeoutMs);
    if (typeof deadline === "object" && "unref" in deadline) deadline.unref();
    const forwardAbort = (): void => hop.abort();
    if (signal.aborted) hop.abort();
    else signal.addEventListener("abort", forwardAbort, { once: true });
    try {
      const response = await fetchImpl(current, { redirect: "manual", signal: hop.signal });
      if (response.status >= 300 && response.status < 400) {
        const next = followed < RUMBLE_REDIRECT_LIMIT ? rumbleRedirectTarget(response.headers.get("location"), current) : null;
        await cancelBody(response);
        if (!next) throw new Error("redirect");
        current = next;
        continue;
      }
      if (!response.ok) {
        await cancelBody(response);
        throw new Error(`HTTP ${response.status}`);
      }
      const text = await readCappedResponse(response, RUMBLE_RESPONSE_MAX_BYTES, "body", hop.signal);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error("unreadable response");
      }
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener("abort", forwardAbort);
    }
  }
  throw new Error("redirect");
}

/** https on rumble.com or a subdomain of it. Null when the hop must not be requested. */
function rumbleRedirectTarget(location: string | null, current: string): string | null {
  if (!location || location.length > 2_000) return null;
  let next: URL;
  try {
    next = new URL(location, current);
  } catch {
    return null;
  }
  if (next.protocol !== "https:") return null;
  if (next.username || next.password) return null;
  if (next.port && next.port !== "443") return null;
  const host = next.hostname.toLowerCase();
  if (host !== "rumble.com" && !host.endsWith(".rumble.com")) return null;
  return next.href;
}

async function cancelBody(response: Response): Promise<void> {
  const body = response.body;
  if (!body) return;
  await body.cancel().catch(() => undefined);
}
