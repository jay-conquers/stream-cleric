import { noticeFromRelay, tipStreamEvent } from "../../shared/donations";
import { normalizeRelayUrl } from "../../shared/kick/protocol";
import { openRelaySocket } from "../../shared/kick/relay-client";
import type { StreamEvent } from "../../shared/stream-event";
import type { ConfigGuard } from "../../shared/config-guard";
import { TipSeen, tipSeenFile } from "./tip-seen";

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/**
 * A second relay socket for Ko-fi and Fourthwall tips.
 * It stays closed until actions or a tip alert is on, and the relay address and secret are set.
 * Kick events on this socket are ignored. The Kick connection is not used.
 */
export class TipClient {
  private socket: { close: () => void } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private url = "";
  private secret = "";
  private delay = RETRY_MIN_MS;
  private seen: TipSeen | null = null;
  private loggedProblem = false;

  constructor(private readonly deps: {
    dir: string;
    relayUrl: () => string;
    relaySecret: () => string;
    actionsEnabled: () => boolean;
    onTip: (event: StreamEvent) => void;
    log: {
      info: (message: string, fields?: Record<string, unknown>) => void;
      error: (message: string, fields?: Record<string, unknown>) => void;
    };
    now?: () => number;
    files?: ConfigGuard;
    open?: typeof openRelaySocket;
    schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  }) {}

  sync(): void {
    let next: { url: string; secret: string } | null = null;
    try {
      next = this.desired();
    } catch (err) {
      this.deps.log.error("tip relay skipped", { message: err instanceof Error ? err.message : "unavailable" });
      this.stop();
      return;
    }
    if (!next) {
      this.stop();
      return;
    }
    if (this.running && this.socket && this.url === next.url && this.secret === next.secret) return;
    this.stop();
    this.running = true;
    this.url = next.url;
    this.secret = next.secret;
    this.delay = RETRY_MIN_MS;
    this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private desired(): { url: string; secret: string } | null {
    if (!this.deps.actionsEnabled()) return null;
    const secret = this.deps.relaySecret().trim();
    if (secret.length < 16) return null;
    const raw = this.deps.relayUrl().trim();
    if (!raw) return null;
    return { url: normalizeRelayUrl(raw), secret };
  }

  private connect(): void {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const open = this.deps.open ?? openRelaySocket;
    try {
      this.socket = open({
        url: this.url,
        secret: this.secret,
        onReady: () => {
          this.delay = RETRY_MIN_MS;
        },
        onEvent: (event) => this.take(event),
        onClose: () => {
          this.socket = null;
          if (!this.running) return;
          this.arm();
        },
      });
    } catch {
      this.socket = null;
      this.arm();
    }
  }

  private arm(): void {
    if (!this.running || this.timer) return;
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, RETRY_MAX_MS);
    const schedule = this.deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.timer = schedule(() => {
      this.timer = null;
      this.connect();
    }, wait);
    this.timer.unref?.();
  }

  private take(event: { source: string; id: string; eventType: string; body: unknown }): void {
    const notice = noticeFromRelay(event);
    if (!notice) return;
    const seen = this.memory();
    if (!seen) return;
    if (!seen.claim(`${notice.provider}:${notice.sourceId}`)) return;
    const stream = tipStreamEvent(notice, Date.now());
    if (!stream) return;
    try {
      this.deps.onTip(stream);
    } catch (err) {
      this.deps.log.error("tip action failed", { message: err instanceof Error ? err.message : "failed" });
    }
  }

  private memory(): TipSeen | null {
    if (this.seen) return this.seen;
    try {
      this.seen = new TipSeen(tipSeenFile(this.deps.dir), this.deps.now ?? Date.now, this.deps.files);
    } catch (err) {
      this.deps.log.error("tip memory skipped", { message: err instanceof Error ? err.message : "unavailable" });
      return null;
    }
    if (this.seen.problem && !this.loggedProblem) {
      this.loggedProblem = true;
      this.deps.log.info("tip memory left unchanged", { reason: this.seen.problem });
    }
    return this.seen;
  }
}
