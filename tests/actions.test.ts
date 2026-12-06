import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACTIONS_NEWER_MESSAGE,
  considerEvent,
  defaultActions,
  emptyActionMemory,
  emptyQueue,
  ACTION_WEBHOOK_BODY_MAX,
  fillActionPlaceholders,
  interpolateActionChat,
  normalizeActions,
  rememberSent,
  type ActionQueue,
  type ActionsFile,
} from "../src/shared/actions";
import type { StreamEvent } from "../src/shared/stream-event";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "config");
const now = 1_000_000;

function event(patch: Partial<StreamEvent> = {}): StreamEvent {
  return {
    v: 1,
    id: "follow:twitch::1",
    sourceId: "1",
    kind: "follow",
    platform: "twitch",
    provider: "",
    channel: "example",
    at: 10,
    actor: { id: "7", login: "ada", displayName: "Ada" },
    amount: null,
    text: "",
    title: "",
    count: 1,
    test: false,
    origin: "live",
    ...patch,
  };
}

function ruleFile(text = "Hi {user}"): ActionsFile {
  const config = defaultActions();
  config.enabled = true;
  config.rules = [
    {
      id: "thanks",
      name: "Thanks",
      enabled: true,
      kinds: ["follow"],
      platforms: [],
      providers: [],
      command: "",
      rewardTitle: "",
      minMinor: null,
      currency: "",
      cooldownMs: 1_000,
      userCooldownMs: 5_000,
      allowTest: false,
      steps: [{ id: "say", type: "chat", text, platforms: ["twitch"] }],
    },
  ];
  return config;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return full.endsWith(".ts") || full.endsWith(".tsx") ? [full] : [];
  });
}

describe("actions config", () => {
  it("loads the golden v1 file and drops unknown fields", () => {
    const raw = JSON.parse(readFileSync(path.join(FIXTURES, "actions-v1.json"), "utf8"));
    const read = normalizeActions(raw);
    expect(read.status).toBe("ready");
    if (read.status !== "ready") return;
    expect(read.rewrite).toBe(false);
    expect(read.config.enabled).toBe(true);
    expect(read.config.sound).toEqual({ volume: 1, outputDeviceId: "speakers" });
    expect(read.config.limits).toEqual({ stepsPerMinute: 120, chatPerMinute: 1, queueCap: 20 });
    expect(read.config.rules).toHaveLength(1);
    expect(read.config.rules[0]?.kinds).toEqual(["follow"]);
    expect(read.config.rules[0]?.steps.map((step) => step.type)).toEqual(["chat", "feature", "future-widget"]);
    const preserved = read.config.rules[0]?.steps[2];
    expect(preserved).toEqual({ id: "widget", type: "future-widget", preserved: true });
    expect(JSON.stringify(preserved)).not.toContain("nope");
    expect(read.config).toEqual(JSON.parse(readFileSync(path.join(FIXTURES, "actions-v1.expected.json"), "utf8")));
  });

  it("treats a missing file as off and does not mutate the input", () => {
    expect(normalizeActions(undefined)).toEqual({ status: "ready", config: defaultActions(), rewrite: false });
    const newer = { version: 99, enabled: true, rules: [{ id: "x" }] };
    const copy = structuredClone(newer);
    const read = normalizeActions(newer);
    expect(read).toEqual({ status: "refused", message: ACTIONS_NEWER_MESSAGE, rewrite: false });
    expect(newer).toEqual(copy);
    expect(normalizeActions({ version: 1.5, enabled: true }).status).toBe("refused");
    expect(normalizeActions({}).status).toBe("ready");
    if (normalizeActions({}).status === "ready") expect(normalizeActions({}).status).toBe("ready");
    const missingEnabled = normalizeActions({ version: 1, rules: [] });
    expect(missingEnabled.status === "ready" && missingEnabled.config.enabled).toBe(false);
  });

  it("migrates version 0 without writing it back", () => {
    const raw = { version: 0, enabled: true };
    const read = normalizeActions(raw);
    expect(raw.version).toBe(0);
    expect(read.status === "ready" && read.config.version === 1 && read.config.enabled).toBe(true);
    expect(read.status === "ready" && read.rewrite).toBe(false);
  });
});

describe("action chat text", () => {
  it("inserts the fixed placeholders once and refuses command-like lines", () => {
    const line = interpolateActionChat("Hi {user} {text}", event({ text: "{random:a|b}\nhi" }));
    expect(line).toEqual({ ok: true, text: "Hi Ada {random:a|b}hi" });
    expect(interpolateActionChat("!so {user}", event())).toEqual({ ok: false, reason: "refused" });
    expect(interpolateActionChat("/ban", event())).toEqual({ ok: false, reason: "refused" });
    expect(interpolateActionChat(".timeout", event())).toEqual({ ok: false, reason: "refused" });
    expect(interpolateActionChat("   ", event())).toEqual({ ok: false, reason: "empty" });
    expect(interpolateActionChat("{text}", event({ text: "!so" }))).toEqual({ ok: false, reason: "refused" });
  });

  it("keeps unknown braces and stops a webhook body at 2000 code points", () => {
    expect(fillActionPlaceholders("Hi {nope} {user}", event())).toBe("Hi {nope} Ada");
    expect(fillActionPlaceholders("", event())).toBe("");
    const capped = fillActionPlaceholders(`${"x".repeat(ACTION_WEBHOOK_BODY_MAX)}{user}`, event());
    expect([...capped].length).toBe(ACTION_WEBHOOK_BODY_MAX);
    expect(capped.endsWith("x")).toBe(true);
  });

});

describe("action matching and limits", () => {
  it("matches a follow, then honors the cooldown on a monotonic clock", () => {
    const config = ruleFile();
    const first = considerEvent(config, event(), emptyActionMemory(), emptyQueue(), now);
    expect(first.type).toBe("enqueue");
    if (first.type !== "enqueue") return;
    expect(first.jobs[0]?.steps[0]).toMatchObject({ type: "chat", run: true, text: "Hi Ada", platforms: ["twitch"] });
    const second = considerEvent(config, event({ id: "follow:twitch::2", sourceId: "2" }), first.memory, first.queue, now + 500);
    expect(second.type).toBe("none");
    const later = considerEvent(config, event({ id: "follow:twitch::3", sourceId: "3", actor: { id: "8", login: "bea", displayName: "Bea" } }), first.memory, first.queue, now + 999);
    expect(later.type).toBe("none");
    const otherUserReady = considerEvent(
      config,
      event({ id: "follow:twitch::4", sourceId: "4", actor: { id: "8", login: "bea", displayName: "Bea" } }),
      first.memory,
      first.queue,
      now + 1_000,
    );
    expect(otherUserReady.type).toBe("enqueue");
  });

  it("does not match a test event, a null amount, or a different currency", () => {
    const config = ruleFile();
    config.rules[0] = { ...config.rules[0]!, kinds: ["cheer"], minMinor: 100, currency: "BITS" };
    const bits = event({
      kind: "cheer",
      id: "cheer:twitch::1",
      amount: { minor: 100, currency: "BITS", display: "100 bits" },
    });
    expect(considerEvent(config, { ...bits, test: true }, emptyActionMemory(), emptyQueue(), now).type).toBe("none");
    expect(considerEvent(config, { ...bits, amount: null }, emptyActionMemory(), emptyQueue(), now).type).toBe("none");
    expect(considerEvent(config, { ...bits, amount: { minor: 100, currency: "USD", display: "$1" } }, emptyActionMemory(), emptyQueue(), now).type).toBe("none");
    expect(considerEvent(config, bits, emptyActionMemory(), emptyQueue(), now).type).toBe("enqueue");
  });

  it("ignores a command echo and a line from the posting account", () => {
    const config = ruleFile();
    config.rules[0] = { ...config.rules[0]!, kinds: ["chat.command"], command: "ask" };
    const memory = rememberSent(emptyActionMemory(), "twitch", "!ask hi", now);
    memory.postingIds = ["bot-1"];
    const echo = event({ kind: "chat.command", platform: "twitch", text: "!ask hi", id: "chat.command:twitch::1" });
    expect(considerEvent(config, echo, memory, emptyQueue(), now + 1).type).toBe("none");
    const own = event({
      kind: "chat.command",
      text: "!ask please",
      actor: { id: "bot-1", login: "clericbot", displayName: "Bot" },
      id: "chat.command:twitch::2",
    });
    expect(considerEvent(config, own, memory, emptyQueue(), now + 1).type).toBe("none");
    const viewer = event({
      kind: "chat.command",
      text: "!ask please",
      actor: { id: "9", login: "viewer", displayName: "Viewer" },
      id: "chat.command:twitch::3",
    });
    const decided = considerEvent(config, viewer, memory, emptyQueue(), now + 1);
    expect(decided.type).toBe("enqueue");
  });

  it("trips at 8 chat steps in one minute and clears the queue", () => {
    const config = ruleFile();
    config.rules[0] = { ...config.rules[0]!, cooldownMs: 0, userCooldownMs: 0 };
    let memory = emptyActionMemory();
    let queue = emptyQueue();
    let tripped = false;
    for (let i = 0; i < 9; i += 1) {
      const decided = considerEvent(
        config,
        event({ id: `follow:twitch::${i}`, sourceId: String(i), actor: { id: String(i), login: `u${i}`, displayName: `U${i}` } }),
        memory,
        queue,
        now + i,
      );
      if (decided.type === "trip") {
        tripped = true;
        expect(i).toBe(8);
        expect(decided.queue).toEqual(emptyQueue());
        expect(decided.message).toContain("too many");
        break;
      }
      expect(decided.type).toBe("enqueue");
      if (decided.type === "enqueue") {
        memory = decided.memory;
        queue = decided.queue;
      }
    }
    expect(tripped).toBe(true);
  });

  it("drops the oldest waiting job when the queue is full", () => {
    const config = ruleFile();
    config.limits.queueCap = 2;
    let queue: ActionQueue = { running: { id: "running", ruleId: "thanks", eventId: "e", steps: [] }, waiting: [] };
    const memory = emptyActionMemory();
    const ids: string[] = [];
    let dropped: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const decided = considerEvent(
        config,
        event({ id: `follow:twitch::${i}`, sourceId: String(i), actor: { id: String(i), login: `u${i}`, displayName: `U${i}` } }),
        memory,
        queue,
        now + 10_000 * i,
      );
      expect(decided.type).toBe("enqueue");
      if (decided.type !== "enqueue") return;
      queue = decided.queue;
      dropped = decided.dropped;
      ids.push(decided.jobs[0]?.id ?? "");
    }
    expect(queue.running?.id).toBe("running");
    expect(queue.waiting.map((job) => job.id)).toEqual(ids.slice(-2));
    expect(dropped.length).toBeGreaterThan(0);
  });

  it("does not enqueue when the master switch is off", () => {
    expect(considerEvent(defaultActions(), event(), emptyActionMemory(), emptyQueue(), now).type).toBe("off");
  });

  it("matches a redeem by its reward title, not the viewer's input", () => {
    const config = ruleFile("Got {text}");
    config.rules[0]!.kinds = ["redeem"];
    config.rules[0]!.rewardTitle = "Hydrate";
    const redeem = event({ kind: "redeem", title: "Hydrate", text: "with ice" });
    const hit = considerEvent(config, redeem, emptyActionMemory(), emptyQueue(), now);
    expect(hit.type).toBe("enqueue");
    if (hit.type !== "enqueue") return;
    expect(hit.jobs[0]?.steps[0]).toMatchObject({ type: "chat", run: true, text: "Got with ice" });
    config.rules[0]!.rewardTitle = "with ice";
    expect(considerEvent(config, redeem, emptyActionMemory(), emptyQueue(), now).type).toBe("none");
  });

  it("reads a channel-point redeem's text with a speech step", () => {
    const config = ruleFile("{text}");
    config.rules[0]!.kinds = ["redeem"];
    config.rules[0]!.rewardTitle = "Speak";
    config.rules[0]!.steps = [{ id: "say", type: "tts", text: "{text}" }];
    const redeem = event({ kind: "redeem", title: "Speak", text: "hello there" });
    const hit = considerEvent(config, redeem, emptyActionMemory(), emptyQueue(), now);
    expect(hit.type).toBe("enqueue");
    if (hit.type !== "enqueue") return;
    expect(hit.jobs[0]?.steps[0]).toMatchObject({ type: "tts", run: true, text: "hello there" });
  });
});

describe("actions wiring", () => {
  it("only the desk runner imports the module", () => {
    const roots = ["src/main", "src/renderer", "src/preload", "src/shared", "packages/bot/src", "packages/relay/src"];
    for (const root of roots) {
      for (const file of walk(root)) {
        if (file.endsWith(`${path.sep}actions.ts`)) continue;
        if (file.endsWith(`${path.sep}actions-form.ts`)) continue;
        if (file.includes(`${path.sep}main${path.sep}actions${path.sep}`)) continue;
        const text = readFileSync(file, "utf8");
        expect(text, file).not.toMatch(/from ["'][^"']*\/actions["']/);
      }
    }
  });
});
