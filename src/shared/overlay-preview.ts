/**
 * One synthetic preview event. It is built with the live scrubbers and
 * marked test, then sent to the editor. It is not a stored stream event.
 */

import { streamEventFrame, type StreamEventFrame } from "./event-frame";
import {
  eventFromIrcCheer,
  eventFromRedeem,
  eventFromTwitchFollow,
  eventFromTwitchNotice,
  streamEventId,
  type StreamEvent,
} from "./stream-event";

export const PREVIEW_TEST_KINDS = ["chat", "follow", "sub", "cheer", "raid", "tip", "redeem", "speech"] as const;

export type PreviewTestKind = (typeof PREVIEW_TEST_KINDS)[number];

const LABELS: Record<PreviewTestKind, string> = {
  chat: "Chat line",
  follow: "Follow",
  sub: "Subscription",
  cheer: "Cheer",
  raid: "Raid",
  tip: "Tip",
  redeem: "Redeem",
  speech: "Speech",
};

export function isPreviewTestKind(kind: string): kind is PreviewTestKind {
  return (PREVIEW_TEST_KINDS as readonly string[]).includes(kind);
}

export function previewTestLabel(kind: string): string {
  return isPreviewTestKind(kind) ? LABELS[kind] : "Preview";
}

/** Editors only, unless the stream checkbox is on. Nothing is queued for a later connection. */
export function previewAudience(onStream: boolean): "editors" | "all" {
  return onStream ? "all" : "editors";
}

export interface PreviewChatLine {
  id: string;
  platform: "test";
  name: string;
  nameColor: string;
  badges: [];
  parts: { type: "text"; text: string }[];
  action: false;
  opacity: 1;
}

export interface PreviewSpeechFrame {
  type: "preview-speech";
  user: string;
  text: string;
  platform: "test";
}

const ACTOR = { id: "preview", login: "preview", displayName: "Preview" };

/** A scrubbed stream event with test set. Chat and speech are not stream events. */
export function previewStreamFrame(kind: string, now = Date.now()): StreamEventFrame | null {
  if (!isPreviewTestKind(kind) || kind === "chat" || kind === "speech") return null;
  const event = rawPreviewEvent(kind, now);
  if (!event) return null;
  const frame = streamEventFrame(event);
  if (!frame || frame.event.test !== true) return null;
  return frame;
}

export function previewChatLine(now = Date.now()): PreviewChatLine {
  return {
    id: `preview-chat-${now}`,
    platform: "test",
    name: "Preview",
    nameColor: "#ffffff",
    badges: [],
    parts: [{ type: "text", text: "This is a test message." }],
    action: false,
    opacity: 1,
  };
}

export function previewSpeech(): PreviewSpeechFrame {
  return {
    type: "preview-speech",
    user: "Preview",
    text: "This is a preview of the speech card.",
    platform: "test",
  };
}

function rawPreviewEvent(kind: PreviewTestKind, now: number): StreamEvent | null {
  const sourceId = `preview-${kind}-${now}`;
  if (kind === "follow") {
    return eventFromTwitchFollow({
      sourceId,
      actor: ACTOR,
      followedAt: new Date(now).toISOString(),
      text: "welcome fan@example.com",
      at: now,
      test: true,
    }, now);
  }
  if (kind === "sub") {
    return eventFromTwitchNotice({
      noticeType: "sub",
      sourceId,
      actor: ACTOR,
      text: "subscribed",
      at: now,
      test: true,
    }, now);
  }
  if (kind === "cheer") {
    return eventFromIrcCheer({
      sourceId,
      bits: 100,
      actor: ACTOR,
      text: "hype https://secret.example/bits",
      at: now,
      test: true,
    }, now);
  }
  if (kind === "raid") {
    return eventFromTwitchNotice({
      noticeType: "raid",
      sourceId,
      actor: ACTOR,
      viewers: 12,
      at: now,
      test: true,
    }, now);
  }
  if (kind === "redeem") {
    return eventFromRedeem({
      sourceId,
      actor: ACTOR,
      title: "Hydrate",
      text: "with ice",
      at: now,
      test: true,
    }, now);
  }
  if (kind === "tip") {
    return {
      v: 1,
      id: streamEventId("tip", "donation", "", sourceId),
      sourceId,
      kind: "tip",
      platform: "donation",
      provider: "",
      channel: "",
      at: now,
      actor: { id: "preview", login: "preview", displayName: "Preview" },
      amount: { minor: 500, currency: "USD", display: "$5.00" },
      text: "thanks /tmp/secret.txt",
      title: "",
      count: 1,
      test: true,
      origin: "live",
    };
  }
  return null;
}
