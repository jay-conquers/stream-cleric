/** Result of asking the bot account to post one action line. */

export type ActionSayPlatform = "twitch" | "youtube" | "kick";

export type ActionSayReason =
  | ""
  | "bot-stopped"
  | "platform-off"
  | "cannot-send"
  | "no-account"
  | "too-long"
  | "empty"
  | "refused"
  | "not-live"
  | "rate"
  | "unreachable"
  | "error";

export interface ActionSayOne {
  platform: ActionSayPlatform;
  posted: boolean;
  reason: ActionSayReason;
  detail: string;
  sentText: string;
}

export interface ActionSayResult {
  results: ActionSayOne[];
}

const LIMITS: Record<ActionSayPlatform, number> = { twitch: 450, youtube: 200, kick: 500 };

export function actionSayPlatforms(value: unknown): ActionSayPlatform[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 3) return null;
  const out: ActionSayPlatform[] = [];
  for (const item of value) {
    if (item !== "twitch" && item !== "youtube" && item !== "kick") return null;
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

export function actionSaySkip(platform: ActionSayPlatform, text: string): ActionSayOne | null {
  const line = text.replace(/\r/g, "").trim();
  if (!line) return { platform, posted: false, reason: "empty", detail: "", sentText: "" };
  const first = [...line].find((char) => char.trim());
  if (first === "!" || first === "/" || first === ".") {
    return { platform, posted: false, reason: "refused", detail: "", sentText: "" };
  }
  const length = platform === "kick" ? [...line].length : line.length;
  if (length > LIMITS[platform]) return { platform, posted: false, reason: "too-long", detail: "", sentText: "" };
  return null;
}

export function stoppedActionSay(platforms: readonly ActionSayPlatform[], reason: ActionSayReason, detail = ""): ActionSayResult {
  return { results: platforms.map((platform) => ({ platform, posted: false, reason, detail, sentText: "" })) };
}
