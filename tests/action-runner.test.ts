import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ActionSayResult } from "../packages/bot/src/action-say";
import { ActionRunner } from "../src/main/actions/runner";
import { overlayLayoutActive, saveOverlayLayout } from "../src/main/overlay-layout";
import { ConfigGuard } from "../src/shared/config-guard";
import { buildAdoptedLayout } from "../src/shared/overlay-layout";
import type { ChatMessage } from "../src/shared/types";
import { tempDir } from "./helpers/bot";

function line(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: patch.id ?? "m1",
    platform: "twitch",
    channel: "example",
    username: patch.username ?? "ada",
    displayName: patch.displayName ?? "Ada",
    authorId: patch.authorId ?? "7",
    color: "",
    badges: [],
    segments: [],
    plainText: patch.plainText ?? "hello",
    timestamp: 1_000,
    kind: patch.kind ?? "system",
    noticeKind: patch.noticeKind,
    amount: patch.amount,
  };
}

function followFile(extra: Record<string, unknown> = {}) {
  return {
    version: 1,
    enabled: true,
    limits: { stepsPerMinute: 60, chatPerMinute: 1, queueCap: 20 },
    rules: [
      {
        id: "thanks",
        name: "Thanks",
        enabled: true,
        kinds: ["follow"],
        cooldownMs: 0,
        userCooldownMs: 0,
        steps: [
          { id: "say", type: "chat", text: "Hi {user}", platforms: ["twitch"] },
          { id: "widget", type: "future-widget", secret: "keep-me" },
        ],
      },
    ],
    ...extra,
  };
}

function harness(dir: string, postingIds: () => string[] = () => []) {
  const posted: string[] = [];
  const notes: string[] = [];
  let activity = 0;
  const runner = new ActionRunner({
    dir,
    now: () => 1_000_000,
    postingIds,
    log: {
      info: (message, fields) => notes.push(`${message} ${JSON.stringify(fields ?? {})}`),
      error: (message, fields) => notes.push(`${message} ${JSON.stringify(fields ?? {})}`),
    },
    post: async (text): Promise<ActionSayResult> => {
      posted.push(text);
      return { results: [{ platform: "twitch", posted: true, reason: "", detail: "", sentText: text }] };
    },
    onActivity: () => {
      activity += 1;
    },
  });
  return { posted, notes, runner, activity: () => activity };
}

describe("action runner", () => {
  it("does nothing when the file is missing, disabled, or newer", async () => {
    const dir = tempDir("cleric-actions-");
    const { posted, runner } = harness(dir);
    runner.offerChat(line({ id: "f1", noticeKind: "follow" }));
    await runner.settled();
    expect(posted).toEqual([]);
    expect(fs.existsSync(path.join(dir, "actions.json"))).toBe(false);

    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({ ...followFile(), enabled: false, note: "stay" }));
    runner.offerChat(line({ id: "f2", noticeKind: "follow" }));
    await runner.settled();
    expect(posted).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "actions.json"), "utf8")).note).toBe("stay");

    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({ version: 99, enabled: true, rules: [] }));
    runner.offerChat(line({ id: "f3", noticeKind: "follow" }));
    await runner.settled();
    expect(posted).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "actions.json"), "utf8")).enabled).toBe(true);
  });

  it("posts a follow through the bot and pauses without rewriting the rules", async () => {
    const dir = tempDir("cleric-actions-");
    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify(followFile()));
    const { posted, notes, runner, activity } = harness(dir);
    runner.offerChat(line({ id: "f1", noticeKind: "follow", displayName: "Ada" }));
    await runner.settled();
    expect(posted).toEqual(["Hi Ada"]);
    expect(activity()).toBe(1);

    runner.offerChat(line({ id: "f2", noticeKind: "follow", username: "bob", displayName: "Bob", authorId: "8" }));
    await runner.settled();
    expect(activity()).toBe(2);
    expect(posted).toEqual(["Hi Ada"]);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "actions.json"), "utf8"));
    expect(saved.enabled).toBe(false);
    expect(saved.rules[0].steps[1]).toEqual({ id: "widget", type: "future-widget", secret: "keep-me" });
    expect(notes.join("\n")).toContain("actions paused");
    expect(notes.join("\n")).not.toContain("Hi Ada");
  });

  it("matches a redeem by title and skips the bot's own command", async () => {
    const dir = tempDir("cleric-actions-");
    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({
      version: 1,
      enabled: true,
      rules: [
        {
          id: "hydrate",
          name: "Hydrate",
          enabled: true,
          kinds: ["redeem"],
          rewardTitle: "Hydrate",
          steps: [{ id: "say", type: "chat", text: "{login} asked {text}", platforms: ["twitch"] }],
        },
        {
          id: "ask",
          name: "Ask",
          enabled: true,
          kinds: ["chat.command"],
          command: "ask",
          steps: [{ id: "say", type: "chat", text: "Asking", platforms: ["twitch"] }],
        },
      ],
    }));
    const { posted, runner } = harness(dir, () => ["77"]);
    runner.offerRedeem({
      redemptionId: "r1",
      rewardTitle: "Hydrate",
      userName: "Ace",
      userLogin: "ace",
      userId: "9",
      userInput: "with ice",
      channel: "example",
    });
    runner.offerChat(line({ id: "cmd", kind: "chat", plainText: "!ask water", authorId: "77", username: "clericbot" }));
    runner.offerChat(line({ id: "viewer", kind: "chat", plainText: "!ask water", authorId: "3", username: "viewer", displayName: "Viewer" }));
    await runner.settled();
    expect(posted).toEqual(["ace asked with ice", "Asking"]);
  });

  it("plays a sound step without a chosen device and still chats if that play fails", async () => {
    const dir = tempDir("cleric-actions-");
    const played: { path: string; volume: number }[] = [];
    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({
      version: 1,
      enabled: true,
      sound: { volume: 1, outputDeviceId: "headphones" },
      rules: [{
        id: "beep",
        name: "Beep",
        enabled: true,
        kinds: ["follow"],
        cooldownMs: 0,
        userCooldownMs: 0,
        steps: [
          { id: "bad", type: "sound", path: "https://example.com/beep.wav" },
          { id: "beep", type: "sound", path: "/tmp/cleric-action.wav", volume: 0.25 },
          { id: "say", type: "chat", text: "Hi {user}", platforms: ["twitch"] },
        ],
      }],
    }));
    const notes: string[] = [];
    const posted: string[] = [];
    const runner = new ActionRunner({
      dir,
      now: () => 1_000_000,
      postingIds: () => [],
      log: {
        info: (message, fields) => notes.push(`${message} ${JSON.stringify(fields ?? {})}`),
        error: (message, fields) => notes.push(`${message} ${JSON.stringify(fields ?? {})}`),
      },
      post: async (text) => {
        posted.push(text);
        return { results: [{ platform: "twitch", posted: true, reason: "", detail: "", sentText: text }] };
      },
      play: async (sound) => {
        played.push(sound);
        throw new Error("The output is unavailable.");
      },
    });
    runner.offerChat(line({ id: "f1", noticeKind: "follow" }));
    await runner.settled();
    expect(played).toEqual([{ path: "/tmp/cleric-action.wav", volume: 0.25 }]);
    expect(posted).toEqual(["Hi Ada"]);
    expect(notes.join("\n")).toContain("unsafe-path");
    expect(notes.join("\n")).toContain("action failed");
    expect(notes.join("\n")).not.toContain("/tmp/cleric-action.wav");
  });

  it("counts a sound toward the minute budget and does not post chat", async () => {
    const dir = tempDir("cleric-actions-");
    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({
      version: 1,
      enabled: true,
      limits: { stepsPerMinute: 1, chatPerMinute: 8, queueCap: 20 },
      rules: [{
        id: "beep",
        name: "Beep",
        enabled: true,
        kinds: ["follow"],
        cooldownMs: 0,
        userCooldownMs: 0,
        steps: [{ id: "beep", type: "sound", path: "/tmp/cleric-action.wav" }],
      }],
    }));
    const played: string[] = [];
    const posted: string[] = [];
    const runner = new ActionRunner({
      dir,
      now: () => 1_000_000,
      postingIds: () => [],
      log: { info: () => undefined, error: () => undefined },
      post: async (text) => {
        posted.push(text);
        return { results: [{ platform: "twitch", posted: true, reason: "", detail: "", sentText: text }] };
      },
      play: async (sound) => {
        played.push(sound.path);
      },
    });
    runner.offerChat(line({ id: "f1", noticeKind: "follow" }));
    await runner.settled();
    runner.offerChat(line({ id: "f2", noticeKind: "follow", username: "bob", displayName: "Bob", authorId: "8" }));
    await runner.settled();
    expect(played).toEqual(["/tmp/cleric-action.wav"]);
    expect(posted).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "actions.json"), "utf8")).enabled).toBe(false);
  });

  it("publishes a sanitized event and a text alert, and stays quiet while disabled", async () => {
    const dir = tempDir("cleric-actions-");
    const frames: { type: string }[] = [];
    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({
      version: 1,
      enabled: false,
      rules: [],
    }));
    const runner = new ActionRunner({
      dir,
      now: () => 1_000_000,
      postingIds: () => [],
      log: { info: () => undefined, error: () => undefined },
      post: async (text) => ({ results: [{ platform: "twitch", posted: true, reason: "", detail: "", sentText: text }] }),
      publish: (frame) => frames.push(frame),
    });
    runner.offerChat(line({ id: "f0", noticeKind: "follow", plainText: "https://secret.example/a" }));
    await runner.settled();
    expect(frames).toEqual([]);

    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({
      version: 1,
      enabled: true,
      rules: [{
        id: "banner",
        name: "Banner",
        enabled: true,
        kinds: ["follow"],
        cooldownMs: 0,
        userCooldownMs: 0,
        steps: [
          { id: "show", type: "alert", title: "Hello {user}", durationMs: 4000 },
          { id: "hook", type: "webhook", url: "https://hooks.example/secret" },
          { id: "beep", type: "sound", path: "/tmp/cleric-action.wav" },
        ],
      }],
    }));
    runner.offerChat(line({ id: "f1", noticeKind: "follow", plainText: "see ada@example.com" }));
    await runner.settled();
    const body = JSON.stringify(frames);
    expect(frames.map((frame) => frame.type)).toEqual(["stream-event", "alert"]);
    expect(body).not.toContain("secret.example");
    expect(body).not.toContain("ada@example.com");
    expect(body).not.toContain("hooks.example");
    expect(body).not.toContain("/tmp/cleric-action.wav");
    expect(body).toContain("Hello Ada");
  });

  it("publishes one scrubbed stream event and runs no steps when a layout is on and actions are off", async () => {
    const dir = tempDir("cleric-layout-events-");
    const guard = new ConfigGuard();
    await saveOverlayLayout(dir, buildAdoptedLayout({
      presetId: "default",
      chatRect: { left: 1632, top: 0, width: 288, height: 1080 },
      cardX: 50,
      cardY: 8,
      cardWidth: 70,
      ids: {
        chat: "11111111-1111-4111-8111-111111111111",
        alerts: "22222222-2222-4222-8222-222222222222",
        speech: "33333333-3333-4333-8333-333333333333",
      },
    }), guard);
    const frames: { type?: string }[] = [];
    let posted = 0;
    let hooked = 0;
    const runner = new ActionRunner({
      dir,
      now: () => 1_000_000,
      postingIds: () => [],
      layoutActive: () => overlayLayoutActive(dir, guard),
      log: { info: () => undefined, error: () => undefined },
      post: async (text) => {
        posted += 1;
        return { results: [{ platform: "twitch", posted: true, reason: "", detail: "", sentText: text }] };
      },
      hook: async () => {
        hooked += 1;
        return { code: "200" };
      },
      publish: (frame) => frames.push(frame),
    });
    runner.offerChat(line({ id: "f0", noticeKind: "follow", plainText: "see https://secret.example/a ada@example.com" }));
    await runner.settled();
    expect(posted).toBe(0);
    expect(hooked).toBe(0);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.type).toBe("stream-event");
    const body = JSON.stringify(frames[0]);
    expect(body).not.toContain("secret.example");
    expect(body).not.toContain("ada@example.com");

    fs.rmSync(path.join(dir, "overlay-layout.json"));
    runner.offerChat(line({ id: "f1", noticeKind: "follow", plainText: "still here" }));
    await runner.settled();
    expect(frames).toHaveLength(1);
    expect(posted).toBe(0);

    fs.writeFileSync(path.join(dir, "overlay-layout.json"), JSON.stringify({ version: 2, layouts: [] }));
    runner.offerChat(line({ id: "f2", noticeKind: "follow", plainText: "newer file" }));
    await runner.settled();
    expect(frames).toHaveLength(1);
    expect(posted).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).version).toBe(2);
  });

  it("still runs action steps when actions are on and a layout is active", async () => {
    const dir = tempDir("cleric-layout-steps-");
    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify(followFile()));
    const frames: { type?: string }[] = [];
    const posted: string[] = [];
    const runner = new ActionRunner({
      dir,
      now: () => 1_000_000,
      postingIds: () => ["bot"],
      layoutActive: () => true,
      log: { info: () => undefined, error: () => undefined },
      post: async (text) => {
        posted.push(text);
        return { results: [{ platform: "twitch", posted: true, reason: "", detail: "", sentText: text }] };
      },
      publish: (frame) => frames.push(frame),
    });
    runner.offerChat(line({ id: "f3", noticeKind: "follow", plainText: "hello" }));
    await runner.settled();
    expect(frames.map((frame) => frame.type)).toEqual(["stream-event"]);
    expect(posted).toEqual(["Hi Ada"]);
  });

  it("publishes nothing when the layout check fails and actions are off", async () => {
    const dir = tempDir("cleric-layout-check-");
    const frames: { type?: string }[] = [];
    let posted = 0;
    const errors: string[] = [];
    const runner = new ActionRunner({
      dir,
      now: () => 1_000_000,
      postingIds: () => [],
      layoutActive: () => {
        throw new Error("disk");
      },
      log: { info: () => undefined, error: (message) => errors.push(message) },
      post: async (text) => {
        posted += 1;
        return { results: [{ platform: "twitch", posted: true, reason: "", detail: "", sentText: text }] };
      },
      publish: (frame) => frames.push(frame),
    });
    runner.offerChat(line({ id: "f4", noticeKind: "follow", plainText: "hello" }));
    await runner.settled();
    expect(frames).toEqual([]);
    expect(posted).toBe(0);
    expect(errors).toContain("layout check failed");
  });
});
