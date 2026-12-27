import { randomBytes } from "node:crypto";
import type { AskCharacterSetting } from "../../shared/ask-ai";
import { screenTtsLine, type BuiltinTtsSettings } from "../../shared/tts-builtin";
import type { TtsItem, TtsState } from "../../shared/tts";

export interface SpokenLine {
  id: string;
  platform: string;
  user: string;
  /** Spoken after pronunciations. */
  text: string;
  /** Shown on the overlay. Pronunciations do not change this. */
  display: string;
  at: number;
  /** Set for an Ask clip. Skips the chat speech filters. The last clip of a pair carries onDone. */
  ask?: {
    volume: number | null;
    gainDb: number | null;
    voice: string;
    /** Empty uses the Speech page model. A set path is this clip's own .onnx file. */
    modelPath?: string;
    cardX: number;
    cardY: number;
    onDone?: () => void;
    /** Ask freshness deadline (04-M1). The line is not spoken after this time. Absent means it never expires. */
    expiresAt?: number;
    /** Called once, on the answer's last clip, when a clip is dropped for passing expiresAt. */
    onExpired?: () => void;
    /** Called once, on the answer's last clip, when the conversion layer says it cannot speak the line. */
    onCannotSpeak?: () => void | Promise<void>;
  } & Partial<AskCharacterSetting>;
  /** Spoken with the alert that already holds the playback lock. The speech card stays hidden. */
  withAlert?: boolean;
  /** This line only. Hear it uses it so the unsaved dropdown, pitch, and pace are spoken. */
  character?: {
    voiceId: string;
    pitch: number;
    lengthScale?: number | null;
  };
  /** Hear it. A repeated preview can reuse the last wav. A live line never sets this. */
  preview?: boolean;
  onDone?: () => void;
}

/**
 * The raw offer shape for lines that already passed their own filters (Ask
 * clips). One named type, shared by BuiltinQueue.offerRaw and
 * BuiltinSpeech.speakDirect so the two cannot drift apart.
 */
export type RawSpeechOffer = Pick<SpeechOffer, "platform" | "user" | "text" | "preview"> & { display: string; ask?: SpokenLine["ask"] };

/** One line offered to the speech queue. BuiltinSpeech.offer uses this same shape. */
export interface SpeechOffer {
  platform: string;
  user: string;
  text: string;
  exempt?: boolean;
  alert?: boolean;
  withAlert?: boolean;
  onDone?: () => void;
  character?: SpokenLine["character"];
  preview?: boolean;
}

/**
 * One queue for built-in speech. External mode uses an HTTP service instead.
 * The caller speaks `current` and then calls `finished`.
 */
export class BuiltinQueue {
  private paused = false;
  private hold = false;
  private current: SpokenLine | null = null;
  private queue: SpokenLine[] = [];
  private pending: SpokenLine[] = [];
  private lastAcceptedAt = 0;
  private readonly lastUserAt = new Map<string, number>();
  private alertTimes: number[] = [];
  readonly stats = { accepted: 0, blocked: 0, cooldown: 0, played: 0, skipped: 0, expired: 0, failed: 0 };
  readonly recent: { t: string; result: string; platform: string; user: string; text: string; reason: string }[] = [];

  constructor(private readonly settings: () => BuiltinTtsSettings) {}

  offer(input: SpeechOffer, nowMs: number): { ok: true; id: string } | { ok: false; reason: string } {
    this.dropOld(nowMs);
    const settings = this.settings();
    const userKey = input.user.trim().toLowerCase();
    const screened = screenTtsLine(input.text, settings, {
      queueLength: this.queue.length + (this.current ? 1 : 0),
      lastAcceptedAt: this.lastAcceptedAt,
      lastUserAt: this.lastUserAt.get(userKey) ?? 0,
      nowMs,
      exempt: input.exempt,
      alert: input.alert,
    });
    if (input.alert) {
      this.alertTimes = this.alertTimes.filter((at) => nowMs - at < 60_000);
      if (this.alertTimes.length >= settings.alertPerMinute) {
        this.stats.blocked += 1;
        this.note("rate", input.platform, input.user, input.text);
        return { ok: false, reason: "rate" };
      }
    }
    if (!screened.ok) {
      if (screened.reason === "cooldown") this.stats.cooldown += 1;
      else this.stats.blocked += 1;
      this.note(screened.reason, input.platform, input.user, input.text);
      return screened;
    }
    const line: SpokenLine = {
      id: `tts-${randomBytes(9).toString("base64url")}`,
      platform: input.platform,
      user: input.user,
      text: screened.text,
      display: screened.display,
      at: nowMs,
      withAlert: input.withAlert === true,
      character: input.character ? { voiceId: input.character.voiceId, pitch: input.character.pitch, lengthScale: input.character.lengthScale } : undefined,
      preview: input.preview === true,
      onDone: input.onDone,
    };
    if (userKey) this.lastUserAt.set(userKey, nowMs);
    this.stats.accepted += 1;
    this.lastAcceptedAt = nowMs;
    if (input.alert) this.alertTimes.push(nowMs);
    if (this.hold) this.pending.push(line);
    else this.queue.push(line);
    this.pump();
    return { ok: true, id: line.id };
  }

  /** Ask clips already passed the Ask filters. They do not take a chat-speech cooldown. */
  offerRaw(input: RawSpeechOffer, nowMs: number): string {
    const line: SpokenLine = {
      id: `ask-${randomBytes(9).toString("base64url")}`,
      platform: input.platform,
      user: input.user,
      text: input.text,
      display: input.display,
      at: nowMs,
      ask: input.ask,
      preview: input.preview === true,
    };
    this.queue.push(line);
    this.pump();
    return line.id;
  }

  /** Pull alert-speech callbacks before the queue is wiped, so a clear still frees the alert. */
  claimLineDones(): Array<() => void> {
    const lines = [this.current, ...this.queue, ...this.pending];
    const dones: Array<() => void> = [];
    for (const line of lines) {
      if (!line?.onDone) continue;
      dones.push(line.onDone);
      line.onDone = undefined;
    }
    return dones;
  }

  /** Pull Ask completion callbacks before the queue is wiped, so a clear still frees the next answer. */
  claimAskDones(): Array<() => void> {
    const lines = [this.current, ...this.queue, ...this.pending];
    const dones: Array<() => void> = [];
    for (const line of lines) {
      if (!line?.ask?.onDone) continue;
      dones.push(line.ask.onDone);
      line.ask = { ...line.ask, onDone: undefined };
    }
    return dones;
  }

  skip(): void {
    if (!this.current) return;
    this.stats.skipped += 1;
    this.note("skipped", this.current.platform, this.current.user, this.current.text);
    this.current = null;
    this.pump();
  }

  /** Drop the current line without playing it: an Ask line that passed its freshness deadline while queued. */
  expireCurrent(): void {
    if (!this.current) return;
    this.stats.expired += 1;
    this.note("expired", this.current.platform, this.current.user, this.current.text);
    this.current = null;
    this.pump();
  }

  remove(id: string): boolean {
    const before = this.queue.length;
    this.queue = this.queue.filter((item) => item.id !== id);
    this.pending = this.pending.filter((item) => item.id !== id);
    if (this.current?.id === id) {
      this.current = null;
      this.pump();
    }
    return this.queue.length !== before || this.current?.id === id;
  }

  clear(): void {
    this.queue = [];
    this.pending = [];
    if (this.current) this.stats.skipped += 1;
    this.current = null;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.pump();
  }

  setHold(on: boolean): void {
    this.hold = on;
  }

  approve(id: string): boolean {
    const index = this.pending.findIndex((item) => item.id === id);
    if (index < 0) return false;
    const [line] = this.pending.splice(index, 1);
    if (line) this.queue.push(line);
    this.pump();
    return true;
  }

  reject(id: string): boolean {
    const index = this.pending.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.pending.splice(index, 1);
    this.stats.skipped += 1;
    return true;
  }

  approveNext(): boolean {
    const next = this.pending[0];
    if (!next) return false;
    return this.approve(next.id);
  }

  finished(id: string, ok: boolean, failure = ""): void {
    if (this.current?.id !== id) return;
    if (ok) this.stats.played += 1;
    else this.stats.failed += 1;
    this.note(ok ? "played" : "failed", this.current.platform, this.current.user, this.current.text, ok ? "" : failure);
    this.current = null;
    this.pump();
  }

  speaking(): SpokenLine | null {
    return this.current;
  }

  /** Ids of every line the queue still holds: speaking, queued, or awaiting approval. */
  liveIds(): Set<string> {
    const ids = new Set<string>();
    for (const line of [this.current, ...this.queue, ...this.pending]) {
      if (line) ids.add(line.id);
    }
    return ids;
  }

  /** The line that will play after the one speaking now. Approvals still waiting are not included. */
  next(): SpokenLine | null {
    return this.queue[0] ?? null;
  }

  state(overlays: number): TtsState {
    return {
      paused: this.paused,
      hold: this.hold,
      status: { twitch: "", youtube: "", youtube_subs: "" },
      overlays_connected: overlays,
      current: this.current,
      queue: this.queue.map(asItem),
      pending: this.pending.map(asItem),
      stats: { ...this.stats },
      recent: this.recent.slice(-40),
    };
  }

  private dropOld(nowMs: number): void {
    const maxAge = this.settings().maxAgeSec * 1000;
    const keep = (item: SpokenLine) => nowMs - item.at <= maxAge;
    const dropped = this.queue.filter((item) => !keep(item));
    this.queue = this.queue.filter(keep);
    this.stats.expired += dropped.length;
  }

  private pump(): void {
    if (this.paused || this.current || this.queue.length === 0) return;
    this.current = this.queue.shift() ?? null;
  }

  private note(result: string, platform: string, user: string, text: string, detail = ""): void {
    const reason = detail.trim() || result;
    this.recent.push({ t: new Date().toISOString(), result, platform, user, text, reason });
    if (this.recent.length > 80) this.recent.shift();
  }
}

function asItem(line: SpokenLine): TtsItem {
  return { id: line.id, platform: line.platform, user: line.user, text: line.display };
}
