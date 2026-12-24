/**
 * What the Ask page is allowed to see.
 * The API key, the import secret, and the provider body are not in these types.
 */

import { ASK_AGENT_LAPSE_MS, type AskProfile } from "./ask-ai";

export const ASK_KEY_REFUSED = "The API key was refused. Save a new key to replace it.";
export const ASK_KEY_MISSING = "No key is saved yet.";
export const ASK_VOICE_MISSING = "That voice is not installed. These clips use the current speech voice.";
export const ASK_REFUSAL = "The provider refused that question.";

/**
 * The latency warning for the agent answerer (#581), shown in Settings where
 * the answerer is chosen and quoted in the docs. A direct model connection
 * stays the default and the recommendation; this is what to expect from the
 * other choice.
 */
export const ASK_AGENT_LATENCY_NOTE = "Answers route through your agent: expect roughly 30 seconds between question and spoken answer.";

/** The lapse rule in the streamer's words, beside the latency warning. */
export const ASK_AGENT_LAPSE_NOTE = `A question with no reply ${ASK_AGENT_LAPSE_MS / 1000} seconds after it is offered is dropped, and a reply after that is never played.`;

export interface AskSpendView {
  spent: number;
  remaining: number | null;
  warn: boolean;
}

export interface AskProfileView {
  profile: AskProfile;
  keySaved: boolean;
  /** True when a webhook secret is stored. The secret itself is not on this view. */
  hookSaved: boolean;
  voiceNote: string;
  spend: AskSpendView;
  /** A short status line. Empty when the last call succeeded. */
  status: string;
  /** Recent questions are counted. Facts are the lines the streamer saved. */
  recall: { exchanges: number; facts: string[] };
}

export interface AskScreen {
  profiles: AskProfileView[];
  voices: string[];
  /** Set when ask.json was written by a newer build. Saving is refused. */
  message: string;
  /** True when ask.json is not on disk yet. The Ask page can then seed Jeeves. */
  missingFile?: boolean;
  /** Newest first. In-memory only; never read from or written to disk. */
  activity?: AskActivityEntry[];
}

/** How many recent Ask outcomes the in-process ring keeps. */
export const ASK_ACTIVITY_LIMIT = 10;

export type AskActivityOutcome = "spoken" | "posted" | "rejected";

/**
 * One recent Ask outcome, in the shape the dashboard feed reads. The answer
 * itself is never copied here: this is a status line, not a second log.
 */
export interface AskActivityEntry {
  id: string;
  /** Epoch ms when the outcome happened. */
  at: number;
  question: string;
  persona: string;
  outcome: AskActivityOutcome;
  /** Short reason for posted/rejected outcomes. Empty for spoken. */
  reason: string;
}

const ACTIVITY_REASONS: Record<string, string> = {
  cooldown: "cooldown",
  "user-cooldown": "their cooldown",
  "queue-full": "queue full",
  blocked: "blocked word",
  prefilter: "filtered",
  spend: "spend limit",
  "too-long": "too long",
  audience: "not allowed",
  empty: "empty question",
  missing: "no API key",
  auth: "key refused",
  refusal: "provider refused",
  "no-agent": "agent offline",
  /** An agent-backed question that got no reply before it lapsed (#581). */
  lapsed: "no reply in time",
  error: "provider error",
  "engine off": "engine off",
  "chat backup": "chat backup",
  "speech queue full": "speech queue full",
  "no chat backup": "no chat backup",
};

export function askActivityReasonLabel(reason: string): string {
  return ACTIVITY_REASONS[reason] ?? reason;
}

/** "Spoken via overlay", "Posted to chat — engine off", "Rejected: cooldown". */
export function askActivityOutcomeLabel(entry: AskActivityEntry): string {
  if (entry.outcome === "spoken") return "Spoken via overlay";
  const reason = entry.reason ? askActivityReasonLabel(entry.reason) : "";
  if (entry.outcome === "posted") return reason ? `Posted to chat — ${reason}` : "Posted to chat";
  return reason ? `Rejected: ${reason}` : "Rejected";
}

/** Truncate a question at a word boundary so the feed stays one line. */
export function shortenAskQuestion(text: string, limit = 72): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, Math.max(0, limit - 1));
  const space = cut.lastIndexOf(" ");
  const body = space > limit * 0.55 ? cut.slice(0, space) : cut;
  return `${body.trimEnd()}…`;
}

/**
 * The optional setup check from the Ask activity issue: at least one enabled
 * profile has no visible chat fallback when speech cannot be heard. Empty
 * means no note. This reads the same screen the feed reads — nothing new.
 */
export function askAudioOnlyNote(screen: AskScreen | null): string {
  const profiles = screen?.profiles ?? [];
  const audioOnly = profiles.some((row) => row.profile.enabled && row.profile.output === "audio" && !row.profile.chatBackup);
  return audioOnly
    ? "An Ask profile is audio-only with chat backup off. If the overlay is muted, viewers get no answer in chat."
    : "";
}

/** Import preview. The secret is not a field here. */
export interface AskImportView {
  found: boolean;
  command: string;
  unknownKeys: string[];
  secretPresent: boolean;
  optInWasOn: boolean;
  hookCommand: string;
  personaFile: string;
  hooks: string[];
  actions: string[];
}
