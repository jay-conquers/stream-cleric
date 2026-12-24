import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { ActionDeskService, type ActionDeskDeps } from "../src/main/action-desk-service";
import type { AlertMedia } from "../src/main/alert-media";
import { ConfigGuard } from "../src/shared/config-guard";
import { emptyRule, emptyStep } from "../src/shared/actions-form";
import { CHEER_DEDUPE_MS } from "../src/shared/feed-toggles";
import type { ChatMessage } from "../src/shared/types";
import { tempDir, writeJson } from "./helpers/tmp";

const WAV = Buffer.from("RIFF____WAVE");

function line(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m-1",
    platform: "twitch",
    channel: "example",
    username: "viewer",
    displayName: "Viewer",
    authorId: "99",
    color: "#ffffff",
    badges: [],
    segments: [{ type: "text", text: "hello" }],
    plainText: "hello",
    timestamp: 1_000,
    kind: "chat",
    ...patch,
  };
}

function cheer(at: number, via?: "irc" | "eventsub"): ChatMessage {
  return line({
    id: `cheer-${at}`,
    noticeKind: "cheer",
    amount: "100 bits",
    timestamp: at,
    cheerVia: via,
    plainText: "cheer",
  });
}

function harness(patch: Partial<ActionDeskDeps> = {}) {
  const dir = tempDir("cleric-actions-");
  const alerts: { event: { type?: string; title?: string; user?: string }; onlyPath: string }[] = [];
  const frames: unknown[] = [];
  const spoken: { platform: string; user: string; text: string }[] = [];
  const posted: { text: string; platforms: string[] }[] = [];
  const log = { info: vi.fn(), error: vi.fn() };
  const resyncLive = vi.fn();
  const registerClips = vi.fn();
  let cheerEvents = false;
  let layout = true;
  const media: AlertMedia = {
    exists: () => true,
    stat: (filePath) => (filePath.endsWith("chime.wav") ? { size: WAV.length, isFile: true } : null),
    stream: () => Readable.from([]),
    read: async (filePath) => {
      if (!filePath.endsWith("chime.wav")) throw new Error("That sound file could not be read.");
      return WAV;
    },
  };
  const deps: ActionDeskDeps = {
    dir: () => dir,
    files: new ConfigGuard(),
    media,
    log,
    cheerEvents: () => cheerEvents,
    channel: () => "examplechannel",
    layoutActive: () => layout,
    postLocal: vi.fn(async (text, platforms) => {
      posted.push({ text, platforms });
      return { results: [] };
    }),
    posters: () => null,
    holdClip: () => "clip-1",
    registerClips,
    broadcast: (event, onlyPath) => alerts.push({ event: event as { type?: string; title?: string; user?: string }, onlyPath }),
    publishFrame: (frame) => frames.push(frame),
    injectChat: (row) => spoken.push(row),
    emitActions: () => undefined,
    resyncLive,
    kickRelayUrl: () => "",
    ...patch,
  };
  return {
    service: new ActionDeskService(deps),
    deps,
    dir,
    alerts,
    frames,
    spoken,
    posted,
    log,
    resyncLive,
    registerClips,
    setCheerEvents: (value: boolean) => {
      cheerEvents = value;
    },
    setLayout: (value: boolean) => {
      layout = value;
    },
  };
}

describe("action desk offers", () => {
  it("offers one action for a repeated cheer and still offers the next one", () => {
    const box = harness();
    box.service.offerChat(cheer(1_000, "irc"));
    box.service.offerChat(cheer(1_000 + CHEER_DEDUPE_MS - 1, "eventsub"));
    expect(box.frames).toHaveLength(1);
    box.service.offerChat(cheer(1_000 + CHEER_DEDUPE_MS, "eventsub"));
    expect(box.frames).toHaveLength(2);
  });

  it("lets EventSub cheers through once that subscription is up, and keeps IRC cheers out", () => {
    const box = harness();
    box.setCheerEvents(true);
    box.service.offerChat(cheer(1_000, "irc"));
    expect(box.frames).toHaveLength(0);
    box.service.offerChat(cheer(2_000, "eventsub"));
    expect(box.frames).toHaveLength(1);
  });

  it("stamps the signed-in channel onto a redeem and logs a failed offer", () => {
    const box = harness();
    box.service.offerRedeem({
      redemptionId: "r-1",
      rewardTitle: "Hydrate",
      userName: "Viewer",
      userLogin: "viewer",
      userId: "99",
      userInput: "",
    });
    expect(box.frames[0]).toMatchObject({ type: "stream-event", event: { kind: "redeem", channel: "examplechannel", title: "Hydrate" } });
    box.setLayout(false);
    const failing = harness({
      dir: () => {
        throw new Error("no desk");
      },
    });
    failing.service.offerChat(line({ noticeKind: "follow" }));
    expect(failing.log.error).toHaveBeenCalledWith("action offer failed", { message: "no desk" });
  });

  it("plays a saved sound step and records a missing file as skipped", async () => {
    const box = harness();
    const rule = emptyRule();
    rule.id = "thanks";
    rule.name = "Thanks";
    rule.enabled = true;
    rule.kinds = ["follow"];
    rule.steps = [{ ...emptyStep("sound"), path: "/tmp/missing.wav" }];
    await box.service.save([rule]);
    await box.service.setEnabled(true);
    box.service.offerChat(line({ id: "follow-1", noticeKind: "follow" }));
    await vi.waitFor(() => expect(box.log.info).toHaveBeenCalledWith("action sound skipped", { reason: "missing" }));
  });
});

describe("action desk controls", () => {
  it("saves rules, turns them on, and panic turns them off", async () => {
    const box = harness();
    expect(() => box.service.save("nope")).toThrow("Could not save actions.");
    const rule = emptyRule();
    rule.id = "thanks";
    rule.name = "Thanks";
    rule.kinds = ["follow"];
    const saved = await box.service.save([rule]);
    expect(saved.rules.map((item) => item.id)).toEqual(["thanks"]);
    expect(saved.allowPrivateHttp).toBe(false);
    const on = await box.service.setEnabled(true);
    expect(on.enabled).toBe(true);
    expect(box.resyncLive).toHaveBeenCalledTimes(1);
    const off = await box.service.panic();
    expect(off.enabled).toBe(false);
    expect(box.resyncLive).toHaveBeenCalledTimes(2);
    box.service.stopTips();
    box.service.syncTips();
  });

  it("skips and clears the alert overlay", () => {
    const box = harness();
    box.service.skip();
    box.service.clear();
    expect(box.alerts).toEqual([
      { event: { type: "overlay-alert-skip" }, onlyPath: "/ws/alerts" },
      { event: { type: "overlay-alert-clear" }, onlyPath: "/ws/alerts" },
    ]);
  });

  it("runs a saved rule by id and refuses an unknown id", async () => {
    const box = harness();
    const rule = emptyRule();
    rule.id = "thanks";
    rule.name = "Thanks";
    rule.enabled = true;
    rule.kinds = ["follow"];
    rule.allowTest = false;
    rule.steps = [emptyStep("chat")];
    await box.service.save([rule]);
    // trigger() refuses while the global switch is off (#610), so the rule
    // is reached with actions on.
    await box.service.setEnabled(true);
    await expect(box.service.trigger("missing")).rejects.toThrow("That action is not saved.");
    await expect(box.service.trigger("thanks")).resolves.toBe("");
    expect(box.posted.map((row) => row.text)).toEqual(["Thanks Test"]);
  });

  it("refuses to trigger a disabled rule but still tests it in the editor", async () => {
    const box = harness();
    const rule = emptyRule();
    rule.id = "thanks";
    rule.name = "Thanks";
    rule.enabled = false;
    rule.kinds = ["follow"];
    rule.allowTest = false;
    rule.steps = [emptyStep("chat")];
    await box.service.save([rule]);
    // Actions are on, so it is the rule's own flag that refuses (#610).
    await box.service.setEnabled(true);
    await expect(box.service.trigger("thanks")).rejects.toThrow("That action is turned off.");
    expect(box.posted).toEqual([]);
    await expect(box.service.test({ ...rule, allowTest: true })).resolves.toBe("");
    expect(box.posted.map((row) => row.text)).toEqual(["Thanks Test"]);
  });

  it("tests an alert, a sound, and speech without posting when the bot is absent", async () => {
    const box = harness({ postLocal: () => null });
    const alert = emptyRule();
    alert.name = "Alert";
    alert.kinds = ["follow"];
    alert.steps = [emptyStep("alert")];
    await expect(box.service.test(alert)).resolves.toBe("");
    expect(box.alerts[0]?.event).toMatchObject({ type: "overlay-alert", title: "Thanks Test", user: "Test" });

    const sound = emptyRule();
    sound.name = "Sound";
    sound.kinds = ["follow"];
    sound.steps = [{ ...emptyStep("sound"), path: "/tmp/chime.wav" }];
    await box.service.test(sound);
    await box.service.test(sound);
    expect(box.registerClips).toHaveBeenCalledTimes(1);
    expect(box.alerts.some((row) => row.event.type === "action-sound")).toBe(true);

    const speech = emptyRule();
    speech.name = "Speech";
    speech.kinds = ["follow"];
    speech.steps = [emptyStep("tts")];
    await box.service.test(speech);
    expect(box.spoken).toEqual([{ platform: "twitch", user: "test", text: "hello" }]);

    const broken = emptyRule();
    broken.name = "Broken";
    broken.kinds = ["follow"];
    broken.steps = [{ ...emptyStep("sound"), path: "/tmp/missing.wav" }];
    await expect(box.service.test(broken)).rejects.toThrow("That sound file could not be read.");
  });

  it("posts through the local bot, and stops when the remote bot is not configured", async () => {
    const box = harness();
    await expect(box.service.postLine("hello", ["twitch"])).resolves.toEqual({ results: [] });
    expect(box.posted).toEqual([{ text: "hello", platforms: ["twitch"] }]);
    writeJson(box.dir, "bot-link.json", { mode: "server", serverUrl: "", adminToken: "0123456789abcdef" });
    await expect(box.service.postLine("hello", ["kick"])).resolves.toEqual({
      results: [{ platform: "kick", posted: false, reason: "bot-stopped", detail: "", sentText: "" }],
    });
    const hook = emptyRule();
    hook.name = "Hook";
    hook.kinds = ["follow"];
    hook.steps = [{ ...emptyStep("webhook"), url: "http://127.0.0.1/hook" }];
    await expect(box.service.test(hook)).rejects.toThrow(/not allowed|private|address/i);
  });
});
