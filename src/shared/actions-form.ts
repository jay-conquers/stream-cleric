import { ACTION_WEBHOOK_BODY_MAX, ACTION_WEBHOOK_METHODS, actionWebhookPayload, fillActionPlaceholders, unknownActionPlaceholder, type ActionWebhookMethod } from "./actions";
import { alertClipKind, type AlertClipKind } from "./alert-media";
import { webhookUrlProblem } from "./hook-url";
import { STREAM_EVENT_KINDS, type StreamEvent, type StreamEventKind } from "./stream-event";
import { DEFAULT_VIDEO_PLACEMENT, normalizePlacement, type VideoPlacement } from "./redeems";
import { interpolateActionChat, type ActionsFile } from "./actions";

/**
 * The action constants and helpers the MCP planner and executor need, without
 * importing the runner's module directly. The architecture test keeps
 * `actions.ts` reachable only through this form layer and the desk runner.
 */
export {
  ACTION_WEBHOOK_BODY_MAX,
  ACTION_WEBHOOK_METHODS,
  CHAT_PLATFORMS,
  PLATFORMS,
  PROVIDERS,
  RULE_CAP,
  STEP_CAP,
  slug,
  unknownActionPlaceholder,
  type ActionProvider,
  type ActionWebhookMethod,
  type ChatPlatform,
} from "./actions";

export const ACTION_PLACEHOLDERS = "{user} {login} {amount} {currency} {text} {count} {platform} {kind}";

export const ACTION_KINDS: readonly StreamEventKind[] = STREAM_EVENT_KINDS;

export const ACTION_KIND_NOTE =
  "Follows, subscriptions, resubscriptions, gifted subs, cheers, raids, and channel points can run on Twitch. Kick follows, new subscriptions, renewals, and gifted subs arrive while actions are on. Super Chat, Super Stickers, memberships, gifted memberships, and milestones can run on YouTube. Chat commands can run on Twitch, YouTube, and Kick. Tips from Ko-fi and Fourthwall can run when the relay is set and actions are on. Stream started and stream ended arrive from Twitch while actions are on, and from the connected YouTube account. Kicks do not arrive yet. Stream started and stream ended stay hidden in chat until you show them under Notices.";

export const ACTION_KIND_LABELS: Record<StreamEventKind, string> = {
  follow: "Follow",
  sub: "Subscription",
  resub: "Resubscription",
  gift: "Gifted sub",
  cheer: "Cheer",
  raid: "Raid",
  redeem: "Channel points",
  superchat: "Super Chat",
  supersticker: "Super Sticker",
  membership: "Membership",
  "gift-membership": "Gifted membership",
  milestone: "Milestone",
  kicks: "Kicks",
  rant: "Rant",
  "stream.online": "Stream started",
  "stream.offline": "Stream ended",
  "chat.command": "Chat command",
  tip: "Tip",
  "hype-train-begin": "Hype Train started",
  "hype-train-record": "Hype Train record",
  "goal-begin": "Goal started",
  "goal-end": "Goal reached",
  charity: "Charity donation",
};

export interface EditorStep {
  id: string;
  type: "chat" | "sound" | "alert" | "webhook" | "tts" | "preserved";
  text: string;
  platforms: string[];
  path: string;
  volume: number;
  title: string;
  seconds: string;
  placement: VideoPlacement;
  preservedType: string;
  url: string;
  method: ActionWebhookMethod;
  body: string;
}

export interface EditorRule {
  id: string;
  name: string;
  enabled: boolean;
  kinds: string[];
  platforms: string[];
  command: string;
  rewardTitle: string;
  minAmount: string;
  currency: string;
  cooldownSeconds: string;
  userCooldownSeconds: string;
  allowTest: boolean;
  providers: string[];
  steps: EditorStep[];
}

export function emptyStep(type: "chat" | "sound" | "alert" | "webhook" | "tts"): EditorStep {
  return {
    id: `step-${Math.random().toString(36).slice(2, 8)}`,
    type,
    text: type === "chat" ? "Thanks {user}" : type === "tts" ? "{text}" : "",
    platforms: [],
    path: "",
    volume: 70,
    title: type === "alert" ? "Thanks {user}" : "",
    seconds: "5",
    placement: { ...DEFAULT_VIDEO_PLACEMENT },
    preservedType: "",
    url: "",
    method: "POST",
    body: "",
  };
}

export function emptyRule(): EditorRule {
  return {
    id: `rule-${Math.random().toString(36).slice(2, 8)}`,
    name: "New action",
    enabled: false,
    kinds: ["follow"],
    platforms: [],
    command: "",
    rewardTitle: "",
    minAmount: "",
    currency: "",
    cooldownSeconds: "0",
    userCooldownSeconds: "0",
    allowTest: false,
    providers: [],
    steps: [emptyStep("chat")],
  };
}

function secondsOf(ms: number): string {
  return String(Math.round(ms / 1000));
}

export function rulesFromFile(config: ActionsFile): EditorRule[] {
  return config.rules.map((rule) => ({
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    kinds: [...rule.kinds],
    platforms: [...rule.platforms],
    command: rule.command,
    rewardTitle: rule.rewardTitle,
    minAmount: rule.minMinor === null ? "" : String(rule.minMinor),
    currency: rule.currency,
    cooldownSeconds: secondsOf(rule.cooldownMs),
    userCooldownSeconds: secondsOf(rule.userCooldownMs),
    allowTest: rule.allowTest,
    providers: [...rule.providers],
    steps: rule.steps.map((step) => {
      const base = emptyStep("chat");
      base.id = step.id;
      if ("preserved" in step) {
        return { ...base, type: "preserved" as const, preservedType: step.type, title: "Kept from this file" };
      }
      if (step.type === "chat") {
        return { ...base, type: "chat", text: step.text, platforms: [...step.platforms] };
      }
      if (step.type === "sound") {
        return { ...base, type: "sound", path: step.path, volume: Math.round((step.volume ?? config.sound.volume) * 100) };
      }
      if (step.type === "alert") {
        return {
          ...base,
          type: "alert",
          title: step.title,
          seconds: secondsOf(step.durationMs),
          path: step.path,
          volume: Math.round((step.volume ?? config.sound.volume) * 100),
          placement: step.placement ? normalizePlacement(step.placement) : { ...DEFAULT_VIDEO_PLACEMENT },
        };
      }
      if (step.type === "webhook") {
        return { ...base, type: "webhook", url: step.url, method: step.method, body: step.body };
      }
      if (step.type === "tts") return { ...base, type: "tts", text: step.text || "{text}" };
      return { ...base, type: "preserved", preservedType: step.type, title: "Kept from this file" };
    }),
  }));
}

function msFrom(seconds: string, fallback: number): number {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return fallback;
  return Math.round(value * 1000);
}

export function validateRules(rules: readonly EditorRule[], options?: { allowPrivateHttp?: boolean }): string[] {
  const errors: string[] = [];
  if (rules.length > 30) errors.push("You can keep up to 30 actions.");
  for (const rule of rules) {
    if (!rule.name.trim()) errors.push("Every action needs a name.");
    if (rule.kinds.length === 0) errors.push(`${rule.name || "An action"} needs at least one event.`);
    if (rule.steps.length === 0) errors.push(`${rule.name || "An action"} needs at least one step.`);
    if (rule.steps.length > 5) errors.push(`${rule.name || "An action"} can have up to 5 steps.`);
    const cooldown = Number(rule.cooldownSeconds);
    if (!Number.isFinite(cooldown) || cooldown < 0 || cooldown > 86_400) errors.push("Cooldown must be between 0 and 24 hours.");
    const userCooldown = Number(rule.userCooldownSeconds);
    if (!Number.isFinite(userCooldown) || userCooldown < 0 || userCooldown > 86_400) errors.push("Per-person cooldown must be between 0 and 24 hours.");
    if (rule.minAmount.trim()) {
      if (!/^\d+$/.test(rule.minAmount.trim())) errors.push("Minimum amount must be a whole number, or left blank.");
      if (!/^[A-Za-z]{3,8}$/.test(rule.currency.trim())) errors.push("A minimum amount needs a currency, such as USD or BITS.");
    }
    for (const step of rule.steps) {
      if (step.type === "chat") {
        const text = step.text.trim();
        if (!text) errors.push("A chat step needs text.");
        const first = [...text].find((char) => char.trim());
        if (first === "!" || first === "/" || first === ".") errors.push("Chat text cannot start with ! / or .");
      }
      if (step.type === "sound") {
        if (!step.path.trim()) errors.push("A sound step needs a file.");
        else if (alertClipKind(step.path) !== "audio") errors.push("Choose a local audio file for the sound step.");
        if (step.volume < 0 || step.volume > 100) errors.push("Volume must be between 0 and 100.");
      }
      if (step.type === "alert") {
        if (!step.title.trim()) errors.push("An alert needs a title.");
        const seconds = step.seconds.trim() ? Number(step.seconds) : 5;
        if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30) errors.push("Max seconds must be a whole number from 1 to 30.");
        if (step.path.trim() && !alertClipKind(step.path)) errors.push("Choose a local audio, image, or video file for the alert.");
      }
      if (step.type === "tts" && !step.text.trim()) errors.push("A Read with TTS step needs text. Use {text} for the viewer's input.");
      if (step.type === "webhook") {
        const problem = webhookUrlProblem(step.url, options?.allowPrivateHttp === true);
        if (problem) errors.push(problem);
        if (!ACTION_WEBHOOK_METHODS.includes(step.method)) errors.push("Choose GET, POST, PUT, or PATCH.");
        if ([...step.body].length > ACTION_WEBHOOK_BODY_MAX) errors.push("The webhook body is too long.");
        const placeholder = unknownActionPlaceholder(step.body);
        if (placeholder) errors.push(placeholder);
      }
    }
  }
  return errors;
}

export function storedRule(rule: EditorRule, raw: Record<string, unknown> | null): Record<string, unknown> {
  const rawSteps = Array.isArray(raw?.steps) ? raw.steps : [];
  const min = rule.minAmount.trim() ? Number(rule.minAmount) : null;
  return {
    ...(raw ?? {}),
    id: rule.id,
    name: rule.name.trim(),
    enabled: rule.enabled,
    kinds: rule.kinds.filter((kind) => STREAM_EVENT_KINDS.includes(kind as StreamEventKind)),
    platforms: rule.platforms.filter((id) => id === "twitch" || id === "youtube" || id === "kick" || id === "rumble"),
    command: rule.command.trim(),
    rewardTitle: rule.rewardTitle.trim(),
    minMinor: min !== null && Number.isInteger(min) && min >= 0 ? min : null,
    currency: rule.currency.trim().toUpperCase(),
    cooldownMs: msFrom(rule.cooldownSeconds, 0),
    userCooldownMs: msFrom(rule.userCooldownSeconds, 0),
    allowTest: rule.allowTest,
    steps: rule.steps.map((step) => {
      const previous = rawSteps.find((item) => {
        const row = item && typeof item === "object" ? (item as { id?: unknown }) : null;
        return row?.id === step.id;
      });
      if (step.type === "preserved") {
        if (previous && typeof previous === "object") return previous;
        return { id: step.id, type: step.preservedType || "kept", preserved: true };
      }
      const kept = previous && typeof previous === "object" ? { ...(previous as Record<string, unknown>) } : {};
      if (step.type === "chat") {
        return {
          ...kept,
          id: step.id,
          type: "chat",
          text: step.text,
          platforms: step.platforms.filter((id) => id === "twitch" || id === "youtube" || id === "kick"),
        };
      }
      if (step.type === "sound") {
        return { ...kept, id: step.id, type: "sound", path: step.path.trim(), volume: Math.min(1, Math.max(0, step.volume / 100)) };
      }
      if (step.type === "webhook") {
        return { ...kept, id: step.id, type: "webhook", url: step.url.trim(), method: step.method, body: step.body };
      }
      if (step.type === "tts") return { ...kept, id: step.id, type: "tts", text: step.text.trim() || "{text}" };
      const seconds = step.seconds.trim() ? Number(step.seconds) : 5;
      const kind = alertClipKind(step.path);
      const alert: Record<string, unknown> = {
        ...kept,
        id: step.id,
        type: "alert",
        title: step.title,
        durationMs: Math.min(30_000, Math.max(1_000, Math.round(seconds * 1000))),
        path: kind ? step.path.trim() : "",
        volume: Math.min(1, Math.max(0, step.volume / 100)),
      };
      if (kind === "video") alert.placement = normalizePlacement(step.placement);
      else delete alert.placement;
      return alert;
    }),
  };
}

const THANK_KIND: Record<string, string> = {
  follow: "follow",
  sub: "sub",
  resub: "resub",
  gift: "subgift",
  cheer: "cheer",
  raid: "raid",
  redeem: "redemption",
};

const THANK_WORD: Record<string, string> = {
  follow: "follows",
  sub: "subscriptions",
  resub: "resubscriptions",
  gift: "gifted subs",
  cheer: "cheers",
  raid: "raids",
  redeem: "redeems",
};

export interface ActionBotFacts {
  linked: boolean;
  platforms: { id: string; account: string | null; accountMode: string }[];
  thanks: Partial<Record<string, { enabled?: boolean }>>;
  commands: { name: string; enabled: boolean; aliases?: string[] }[];
}

export function actionNotices(rule: EditorRule, bot: ActionBotFacts | null): string[] {
  if (!bot) return [];
  const notes: string[] = [];
  if (!bot.linked) notes.push("The bot server is not linked.");
  const targets = new Set<string>();
  for (const step of rule.steps) {
    if (step.type !== "chat") continue;
    const chosen = step.platforms.length > 0 ? step.platforms : rule.platforms;
    if (chosen.length === 0) {
      targets.add("twitch");
      targets.add("youtube");
      targets.add("kick");
    } else {
      for (const id of chosen) targets.add(id);
    }
  }
  if (targets.has("twitch")) {
    const twitch = bot.platforms.find((item) => item.id === "twitch");
    if (!twitch?.account) notes.push("The bot has no Twitch account, so this step will not post.");
    else if (twitch.accountMode === "channel") notes.push("Twitch is set to the channel account, so this posts as the streamer, the same as a command.");
  }
  if (targets.has("kick")) notes.push("Kick posts as the signed-in Kick account. There is no second Kick account.");
  if (targets.has("youtube")) notes.push("YouTube posts only while that broadcast is live, and each post spends 20 Data API units.");
  if (rule.steps.some((step) => step.type === "chat")) {
    for (const kind of rule.kinds) {
      const thank = THANK_KIND[kind];
      if (thank && bot.thanks[thank]?.enabled) notes.push(`The bot thank-you for ${THANK_WORD[kind] ?? kind} is on, so that event can post twice.`);
    }
  }
  const command = rule.command.trim().replace(/^!+/, "").toLowerCase();
  if (command && rule.kinds.includes("chat.command")) {
    const clash = bot.commands.some((item) => item.enabled && [item.name, ...(item.aliases ?? [])].some((name) => name.trim().replace(/^!+/, "").toLowerCase() === command));
    if (clash) notes.push("A bot command with this name is on, so chat can reply twice.");
  }
  if (rule.providers.length > 0) notes.push(`This file limits this action to ${rule.providers.join(", ")}. Saving keeps that limit.`);
  return notes;
}

export interface EditorTestOp {
  type: "sound" | "alert" | "chat" | "webhook" | "tts";
  path: string;
  volume: number;
  durationMs: number;
  title: string;
  placement?: VideoPlacement;
  text: string;
  platforms: Array<"twitch" | "youtube" | "kick">;
  url: string;
  method: ActionWebhookMethod;
}

export function planEditorTest(rule: EditorRule): { error: string; ops: EditorTestOp[] } {
  const problems = validateRules([rule]);
  if (problems[0]) return { error: problems[0], ops: [] };
  const chats = rule.steps.filter((step) => step.type === "chat");
  const media = rule.steps.some((step) => step.type === "sound" || step.type === "alert" || step.type === "webhook");
  if (chats.length > 0 && !rule.allowTest && !media) return { error: "Turn on Allow test before a test can post in chat.", ops: [] };
  const ops: EditorTestOp[] = [];
  for (const step of rule.steps) {
    const sample = sampleEvent(rule, testPlatforms(rule, step.type === "chat" ? step : emptyStep("chat"))[0] ?? "twitch");
    if (step.type === "sound") ops.push({ type: "sound", path: step.path, volume: step.volume / 100, durationMs: 0, title: "", text: "", platforms: [], url: "", method: "POST" });
    if (step.type === "alert") {
      const seconds = step.seconds.trim() ? Number(step.seconds) : 5;
      const title = interpolateActionChat(step.title, sample);
      if (!title.ok) return { error: title.reason === "empty" ? "An alert needs a title." : "Alert title cannot start with ! / or .", ops: [] };
      ops.push({
        type: "alert",
        path: step.path,
        volume: step.volume / 100,
        durationMs: Math.min(30_000, Math.max(1_000, Math.round(seconds * 1000))),
        title: title.text,
        placement: alertClipKind(step.path) === "video" ? step.placement : undefined,
        text: "",
        platforms: [],
        url: "",
        method: "POST",
      });
    }
    if (step.type === "webhook") {
      ops.push({
        type: "webhook",
        path: "",
        volume: 0,
        durationMs: 0,
        title: "",
        text: step.method === "GET" ? "" : step.body.trim() ? fillActionPlaceholders(step.body, sample) : actionWebhookPayload(sample),
        platforms: [],
        url: step.url.trim(),
        method: step.method,
      });
    }
    if (step.type === "tts") {
      const text = fillActionPlaceholders(step.text || "{text}", { ...sample, text: sample.text || "hello" }).trim();
      ops.push({ type: "tts", path: "", volume: 0, durationMs: 0, title: "", text: text || "This is a test of the reward.", platforms: [], url: "", method: "POST" });
    }
    if (step.type === "chat" && rule.allowTest) {
      const line = interpolateActionChat(step.text, sample);
      if (!line.ok) return { error: line.reason === "empty" ? "A chat step needs text." : "Chat text cannot start with ! / or .", ops: [] };
      ops.push({ type: "chat", path: "", volume: 0, durationMs: 0, title: "", text: line.text, platforms: testPlatforms(rule, step), url: "", method: "POST" });
    }
  }
  return { error: "", ops };
}

function testPlatforms(rule: EditorRule, step: EditorStep): Array<"twitch" | "youtube" | "kick"> {
  const raw = step.platforms.length > 0 ? step.platforms : rule.platforms;
  const ids = raw.filter((id): id is "twitch" | "youtube" | "kick" => id === "twitch" || id === "youtube" || id === "kick");
  return ids.length > 0 ? ids : ["twitch"];
}

function sampleEvent(rule: EditorRule, platform: "twitch" | "youtube" | "kick"): StreamEvent {
  const asked = rule.kinds.find((kind): kind is StreamEventKind => STREAM_EVENT_KINDS.includes(kind as StreamEventKind)) ?? "follow";
  const minor = rule.minAmount.trim() ? Number(rule.minAmount) : null;
  const currency = rule.currency.trim().toUpperCase();
  const amount = minor !== null && Number.isInteger(minor) && minor >= 0 && /^[A-Z]{3,8}$/.test(currency)
    ? { minor, currency, display: `${minor} ${currency}` }
    : null;
  return {
    v: 1,
    id: `test:${platform}::test`,
    sourceId: "test",
    kind: asked,
    platform,
    provider: "",
    channel: "example",
    at: 0,
    actor: { id: "", login: "test", displayName: "Test" },
    amount,
    text: "",
    title: "",
    count: 1,
    test: true,
    origin: "live",
  };
}

export function editorRule(value: unknown): EditorRule {
  if (!value || typeof value !== "object") throw new Error("Could not save actions.");
  const row = value as EditorRule;
  if (typeof row.id !== "string" || typeof row.name !== "string" || !Array.isArray(row.kinds) || !Array.isArray(row.steps)) {
    throw new Error("Could not save actions.");
  }
  for (const step of row.steps) {
    if (!step || typeof step !== "object" || typeof step.id !== "string" || typeof step.type !== "string") {
      throw new Error("Could not save actions.");
    }
  }
  return row;
}

export { plainIpcError } from "./ipc-error";

export function clipKindOf(path: string): AlertClipKind | "" {
  return alertClipKind(path) ?? "";
}
