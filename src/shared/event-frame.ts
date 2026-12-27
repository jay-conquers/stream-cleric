import { sanitizeEventText, STREAM_EVENT_KINDS, type StreamEvent, type StreamEventKind } from "./stream-event";

const URL_TEXT = /[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const EMAIL_TEXT = /\b[^\s@]+@[^\s@]+\.[^\s@]+\b/g;
const WINDOWS_PATH = /\b[A-Za-z]:\\[^\s"]+/g;
/**
 * An absolute path, wherever it starts: after whitespace, or attached to a
 * quote, an equals sign, a bracket, or other punctuation. The prefix is kept
 * so the sentence around the path does not run together.
 */
const UNIX_PATH = /(^|[\s"'=([{,:;])((?:\/(?:[\w.@+-]+\/)+[\w.@+-]+)|(?:\.{0,2}\/?(?:[\w.@+-]+\/)+[\w.@+-]*\.[A-Za-z][A-Za-z0-9]{0,7}))/g;
/**
 * A relative path that the absolute rule cannot see: a Windows-relative
 * fragment with a file extension, a path that begins with `./` or `../`, or a
 * path under a media-ish directory. Dates (`12/27`), ratios (`24/7`), and
 * slash-bearing prose (`and/or`) carry no extension, no relative marker, and
 * no media directory, so they stay.
 */
const MEDIA_DIR = "(?:artifacts|cache|clips|exports|highlights|media|pool|recordings|runs|segments|sources|thumbnails|tiles|transcripts)";
const RELATIVE_PATH = new RegExp(
  `(^|[\\s"'=([{,:;])((?:\\.{1,2}[\\\\/]|${MEDIA_DIR}[\\\\/])(?:[\\w.@+-]+[\\\\/]?)+|(?:[\\w.@+-]+[\\\\/])+[\\w.@+-]*\\.[A-Za-z][A-Za-z0-9]{0,7})`,
  "gi",
);
/** An absolute path made only of numbers (`/12/24/2026`) is a date, not a path. */
const NUMERIC_PATH = /^\/(?:\d+\/)*\d+$/;

/** Plain text for a public frame. URLs, emails, and filesystem paths are removed. */
export function scrubPublicText(value: string, max: number): string {
  const cleaned = value
    .replace(URL_TEXT, "")
    .replace(EMAIL_TEXT, "")
    .replace(WINDOWS_PATH, "")
    .replace(UNIX_PATH, (match, prefix: string, path: string) => (NUMERIC_PATH.test(path) ? match : prefix))
    .replace(RELATIVE_PATH, (_match, prefix: string) => prefix);
  return sanitizeEventText(cleaned, max).trim();
}

export interface StreamEventFrame {
  v: 1;
  type: "stream-event";
  event: StreamEvent;
}

export interface AlertEventFrame {
  v: 1;
  type: "alert";
  alert: {
    v: 1;
    id: string;
    eventId: string;
    title: string;
    user: string;
    amount: string;
    text: string;
    durationMs: number;
  };
}

export type EventSocketFrame = StreamEventFrame | AlertEventFrame;

export interface OverlayAlertMessage {
  type: "overlay-alert";
  media: "audio" | "image" | "video" | "";
  clip: string;
  volume: number;
  durationMs: number;
  title: string;
  user: string;
  amount: string;
  text: string;
  box: { left: number; top: number; width: number; height: number } | null;
}

/** Page message for one action alert. `clip` is a loopback id, never a path. */
export function overlayAlertMessage(input: {
  media: "audio" | "image" | "video" | "";
  clip: string;
  volume: number;
  durationMs: number;
  title: string;
  user: string;
  amount: string;
  text: string;
  box?: { left: number; top: number; width: number; height: number } | null;
}): OverlayAlertMessage {
  const clip = /^[a-f0-9]{32}$/.test(input.clip) ? input.clip : "";
  const media = clip ? input.media : "";
  const duration = Number.isFinite(input.durationMs) ? Math.min(30_000, Math.max(1_000, Math.round(input.durationMs))) : 5_000;
  const volume = Number.isFinite(input.volume) ? Math.min(1, Math.max(0, input.volume)) : 0;
  return {
    type: "overlay-alert",
    media,
    clip,
    volume,
    durationMs: duration,
    title: scrubPublicText(input.title, 200),
    user: scrubPublicText(input.user, 40),
    amount: scrubPublicText(input.amount, 40),
    text: scrubPublicText(input.text, 200),
    box: input.box ?? null,
  };
}

/** A copy of one stream event with only the public fields. */
export function streamEventFrame(event: StreamEvent): StreamEventFrame | null {
  if (!STREAM_EVENT_KINDS.includes(event.kind)) return null;
  const amount = event.amount;
  return {
    v: 1,
    type: "stream-event",
    event: {
      v: 1,
      id: scrubPublicText(event.id, 180),
      sourceId: scrubPublicText(event.sourceId, 120),
      kind: event.kind as StreamEventKind,
      platform: event.platform,
      provider: event.provider,
      channel: scrubPublicText(event.channel, 40),
      at: Number.isFinite(event.at) ? event.at : 0,
      actor: {
        id: scrubPublicText(event.actor.id, 80),
        login: scrubPublicText(event.actor.login, 40),
        displayName: scrubPublicText(event.actor.displayName, 40),
      },
      amount: amount
        ? {
            minor: Number.isInteger(amount.minor) && amount.minor >= 0 ? amount.minor : 0,
            currency: scrubPublicText(amount.currency, 8),
            display: scrubPublicText(amount.display, 40),
          }
        : null,
      text: scrubPublicText(event.text, 200),
      title: scrubPublicText(event.title, 80),
      count: Number.isInteger(event.count) && event.count > 0 ? Math.min(event.count, 10_000) : 1,
      test: event.test === true,
      origin: event.origin === "shared" || event.origin === "replay" ? event.origin : "live",
    },
  };
}

/** Text-only alert. No sound path, image, or video bytes. */
export function alertEventFrame(input: {
  id: string;
  eventId: string;
  title: string;
  user: string;
  amount: string;
  text: string;
  durationMs: number;
}): AlertEventFrame {
  const duration = Number.isFinite(input.durationMs) ? Math.min(30_000, Math.max(1_000, Math.round(input.durationMs))) : 5_000;
  return {
    v: 1,
    type: "alert",
    alert: {
      v: 1,
      id: scrubPublicText(input.id, 180),
      eventId: scrubPublicText(input.eventId, 180),
      title: scrubPublicText(input.title, 200) || "Alert",
      user: scrubPublicText(input.user, 40),
      amount: scrubPublicText(input.amount, 40),
      text: scrubPublicText(input.text, 200),
      durationMs: duration,
    },
  };
}
