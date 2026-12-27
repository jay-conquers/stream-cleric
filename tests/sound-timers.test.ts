import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { buildChimeWav } from "../src/shared/chat-alert";
import { Logger } from "../src/shared/logger";
import { SoundTimerEngine } from "../src/main/sound-timers/engine";
import { readSoundTimers, soundTimersFile } from "../src/main/sound-timers/store";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { OverlayServer } from "../src/main/server";
import { SoundTimersView } from "../src/renderer/components/SoundTimersView";
import {
  SoundTimerClock,
  deskLiveSignals,
  formatMinutes,
  gapText,
  parseMinutes,
  soundTimerFromInput,
  soundTimersShouldRun,
  type SoundTimer,
  type SoundTimersSnapshot,
} from "../src/shared/sound-timers";
import type { WithoutSeq, AppEvent } from "../src/shared/types";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const FIVE = 5 * 60_000;
const ONE = 60_000;

function timer(patch: Partial<SoundTimer> = {}): SoundTimer {
  return {
    id: "one",
    name: "Farts",
    enabled: true,
    filePaths: ["/sounds/a.mp3"],
    delayMs: FIVE,
    minMs: ONE,
    maxMs: FIVE,
    ...patch,
  };
}

describe("sound timer schedule", () => {
  it("starts at the delay when going live and plays only after the random wait", () => {
    const clock = new SoundTimerClock();
    const row = timer();
    clock.goLive([row], 1_000);
    expect(clock.advance([row], 1_000, () => 0)).toEqual([]);
    expect(clock.phase("one")).toBe("delay");
    expect(clock.dueAt("one")).toBe(1_000 + FIVE);

    expect(clock.advance([row], 1_000 + FIVE, () => 0)).toEqual([{ id: "one", play: false }]);
    expect(clock.phase("one")).toBe("random");
    expect(clock.dueAt("one")).toBe(1_000 + FIVE + ONE);

    expect(clock.advance([row], 1_000 + FIVE + ONE, () => 1)).toEqual([{ id: "one", play: true }]);
    expect(clock.phase("one")).toBe("delay");
    expect(clock.dueAt("one")).toBe(1_000 + FIVE + ONE + FIVE);
  });

  it("uses the max wait when the roll is 1 and the min when the roll is 0", () => {
    const clock = new SoundTimerClock();
    const row = timer();
    clock.goLive([row], 0);
    clock.advance([row], FIVE, () => 1);
    expect(clock.dueAt("one")).toBe(FIVE + FIVE);
    clock.advance([row], FIVE + FIVE, () => 0);
    clock.advance([row], FIVE + FIVE + FIVE, () => 0);
    expect(clock.dueAt("one")).toBe(FIVE + FIVE + FIVE + ONE);
  });

  it("drops a pending wait when going offline and does not play it later", () => {
    const clock = new SoundTimerClock();
    const row = timer();
    clock.goLive([row], 0);
    clock.advance([row], FIVE, () => 0);
    expect(clock.phase("one")).toBe("random");
    clock.goOffline();
    expect(clock.isLive()).toBe(false);
    expect(clock.advance([row], FIVE + FIVE, () => 0)).toEqual([]);
    expect(clock.phase("one")).toBe("idle");
    clock.goLive([row], 9_000);
    expect(clock.phase("one")).toBe("delay");
    expect(clock.advance([row], 9_000, () => 0).some((action) => action.play)).toBe(false);
  });

  it("runs two timers on their own clocks and skips one that is off or has min above max", () => {
    const clock = new SoundTimerClock();
    const fast = timer({ id: "fast", delayMs: 1_000, minMs: 1_000, maxMs: 1_000 });
    const slow = timer({ id: "slow", delayMs: 5_000, minMs: 1_000, maxMs: 1_000 });
    const off = timer({ id: "off", enabled: false });
    const backwards = timer({ id: "back", minMs: 5_000, maxMs: 1_000 });
    clock.goLive([fast, slow, off, backwards], 0);
    expect(clock.phase("fast")).toBe("delay");
    expect(clock.phase("slow")).toBe("delay");
    expect(clock.phase("off")).toBe("idle");
    expect(clock.phase("back")).toBe("idle");
    const mid = clock.advance([fast, slow, off, backwards], 2_000, () => 0);
    expect(mid).toEqual([{ id: "fast", play: false }]);
    expect(clock.phase("slow")).toBe("delay");
    const played = clock.advance([fast, slow], 3_000, () => 0);
    expect(played).toEqual([{ id: "fast", play: true }]);
    expect(clock.phase("slow")).toBe("delay");
  });
});

describe("live signals already on the desk", () => {
  it("runs only when an enabled platform is confirmed live", () => {
    expect(soundTimersShouldRun(deskLiveSignals({
      twitchEnabled: true,
      twitchStream: { live: true },
      youtubeEnabled: true,
      youtubeState: "connecting",
      kickEnabled: true,
      kickLiveKnown: false,
      kickLive: false,
    }))).toBe(true);

    expect(soundTimersShouldRun(deskLiveSignals({
      twitchEnabled: true,
      twitchStream: null,
      youtubeEnabled: true,
      youtubeState: "reconnecting",
      kickEnabled: true,
      kickLiveKnown: false,
      kickLive: true,
    }))).toBe(false);

    expect(soundTimersShouldRun(deskLiveSignals({
      twitchEnabled: true,
      twitchStream: { live: false },
      youtubeEnabled: true,
      youtubeState: "offline",
      kickEnabled: false,
      kickLiveKnown: true,
      kickLive: true,
    }))).toBe(false);

    expect(soundTimersShouldRun(deskLiveSignals({
      twitchEnabled: false,
      twitchStream: { live: true },
      youtubeEnabled: true,
      youtubeState: "live",
      kickEnabled: false,
      kickLiveKnown: false,
      kickLive: false,
    }))).toBe(true);

    expect(soundTimersShouldRun(deskLiveSignals({
      twitchEnabled: false,
      twitchStream: null,
      youtubeEnabled: false,
      youtubeState: "offline",
      kickEnabled: true,
      kickLiveKnown: true,
      kickLive: true,
    }))).toBe(true);
  });
});

describe("sound timer config", () => {
  it("loads a missing file as empty and does not write it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-timers-"));
    const read = readSoundTimers(dir);
    expect(read.refused).toBe(false);
    expect(read.config.timers).toEqual([]);
    expect(fs.existsSync(soundTimersFile(dir))).toBe(false);
    fs.writeFileSync(soundTimersFile(dir), JSON.stringify({
      version: 1,
      volume: 0.4,
      outputDeviceId: "old-device",
      timers: [],
    }));
    const kept = readSoundTimers(dir);
    expect(kept.refused).toBe(false);
    expect(kept.config.volume).toBe(0.4);
    expect(kept.config).not.toHaveProperty("outputDeviceId");
  });

  it("rejects a negative wait and a minimum above the maximum", () => {
    expect(parseMinutes(-1)).toBeNull();
    expect(parseMinutes("0.5")).toBe(30_000);
    expect(parseMinutes(24 * 60)).toBe(24 * 60 * 60_000);
    expect(parseMinutes(24 * 60 + 1)).toBeNull();
    expect(soundTimerFromInput({ name: "Late", enabled: true, filePaths: ["/a.mp3"], delayMinutes: 5, minMinutes: 5, maxMinutes: 1 }, "t1").ok).toBe(false);
    const saved = soundTimerFromInput({ name: "  ", enabled: true, filePaths: [" /a.mp3 ", "", "/a.mp3", "/b.wav"], delayMinutes: "5", minMinutes: "1", maxMinutes: "5" }, "t1");
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.timer.name).toBe("Timer");
    expect(saved.timer.filePaths).toEqual(["/a.mp3", "/b.wav"]);
    expect(gapText(saved.timer.delayMs, saved.timer.minMs, saved.timer.maxMs)).toBe("Sounds are 6 to 10 minutes apart.");
    expect(formatMinutes(30_000)).toBe("0.5");
  });

  it("leaves a newer file untouched", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-timers-new-"));
    fs.writeFileSync(soundTimersFile(dir), JSON.stringify({ version: 9, timers: [{ id: "keep", name: "Keep" }] }));
    const read = readSoundTimers(dir);
    expect(read.refused).toBe(true);
    expect(JSON.parse(fs.readFileSync(soundTimersFile(dir), "utf8")).version).toBe(9);
  });
});

describe("sound timer playback", () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  it("plays a live sound on the alerts socket at the timer volume, and not in the app", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-play-"));
    const wav = path.join(dir, "one.wav");
    const missing = path.join(dir, "gone.wav");
    fs.writeFileSync(wav, buildChimeWav());
    const started = await start(dir);
    closers.push(started.close);
    const alerts = await listen(started.port, "/ws/alerts");
    const layoutMessages: string[] = [];
    const layoutSocket = new WebSocket(`ws://127.0.0.1:${started.port}/ws/layout?ticket=${authSigner.mintSocketTicket("layout")}`);
    layoutSocket.addEventListener("message", (event) => layoutMessages.push(String(event.data)));
    await new Promise<void>((resolve, reject) => {
      layoutSocket.addEventListener("open", () => resolve());
      layoutSocket.addEventListener("error", () => reject(new Error("layout socket failed")));
    });
    const saved = await started.engine.saveTimer({
      name: "Farts",
      enabled: true,
      filePaths: [missing, wav],
      delayMinutes: 0.01,
      minMinutes: 0.01,
      maxMinutes: 0.01,
    });
    await started.engine.saveAudio({ volume: 0.4 });
    started.engine.setLive(true);
    const body = await alerts.nextPlay();
    const frame = JSON.parse(body) as { type: string; volume: number; id: string };
    expect(frame.type).toBe("sound-timer-play");
    expect(frame.volume).toBe(0.4);
    await until(() =>
      layoutMessages.some((line) => (JSON.parse(line) as { type?: string }).type === "now-playing"),
    );
    const cue = layoutMessages.map((line) => JSON.parse(line) as { type?: string; name?: string; timerId?: string }).find((item) => item.type === "now-playing");
    expect(cue).toMatchObject({ type: "now-playing", name: "Farts" });
    expect(layoutMessages.join("\n")).not.toContain(wav);
    expect(layoutMessages.join("\n")).not.toContain("audioBase64");
    layoutSocket.close();
    expect(started.events.some((event) => event.type === "sound-timer-play")).toBe(false);
    const media = await fetch(`http://127.0.0.1:${started.port}/overlay/timer-sound/${frame.id}`);
    expect(media.status).toBe(200);
    expect(media.headers.get("content-type")).toBe("audio/wav");
    expect(started.log.lines.join("\n")).not.toContain(wav);
    expect(started.log.lines.join("\n")).not.toContain("secret");
    expect(saved.timers[0]?.playable).toBe(true);
    expect(saved.overlayUrl).toBe(`http://127.0.0.1:${started.port}/overlay/alerts`);
    started.engine.setLive(false);
  });

  it("does not announce a desk test play on the layout socket", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-test-play-"));
    const wav = path.join(dir, "one.wav");
    fs.writeFileSync(wav, buildChimeWav());
    const started = await start(dir);
    closers.push(started.close);
    const layoutMessages: string[] = [];
    const layoutSocket = new WebSocket(`ws://127.0.0.1:${started.port}/ws/layout?ticket=${authSigner.mintSocketTicket("layout")}`);
    layoutSocket.addEventListener("message", (event) => layoutMessages.push(String(event.data)));
    await new Promise<void>((resolve, reject) => {
      layoutSocket.addEventListener("open", () => resolve());
      layoutSocket.addEventListener("error", () => reject(new Error("layout socket failed")));
    });
    const saved = await started.engine.saveTimer({
      name: "Farts",
      enabled: true,
      filePaths: [wav],
      delayMinutes: 1,
      minMinutes: 1,
      maxMinutes: 1,
    });
    const timerId = saved.timers[0]?.id;
    if (!timerId) throw new Error("missing timer");
    await started.engine.test(timerId);
    // Wait for the play itself to land on the desk side; the layout cue is
    // sent (or not) with that same play, so it has had its chance by then.
    await until(() => started.events.some((event) => event.type === "sound-timer-play"));
    expect(layoutMessages.some((line) => line.includes("now-playing"))).toBe(false);
    layoutSocket.close();
  });

  it("does not play a wait that was in progress when the channel goes offline", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-offline-"));
    const wav = path.join(dir, "one.wav");
    fs.writeFileSync(wav, buildChimeWav());
    const started = await start(dir);
    closers.push(started.close);
    const timers = await listen(started.port, "/ws/alerts");
    await started.engine.saveTimer({
      name: "Late",
      enabled: true,
      filePaths: [wav],
      delayMinutes: 0.01,
      minMinutes: 0.01,
      maxMinutes: 0.01,
    });
    started.engine.setLive(true);
    await delay(700);
    expect(timers.plays).toEqual([]);
    started.engine.setLive(false);
    await delay(800);
    expect(timers.plays).toEqual([]);
    expect(started.events.some((event) => event.type === "sound-timer-play")).toBe(false);
  });

  it("cancels a play that is still loading when the channel goes offline", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-cancel-"));
    const wav = path.join(dir, "one.wav");
    fs.writeFileSync(wav, buildChimeWav());
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let engine: SoundTimerEngine | null = null;
    const started = await start(dir, {
      readFile: async () => {
        engine?.setLive(false);
        await gate;
        return { mime: "audio/wav", bytes: Buffer.from(buildChimeWav()) };
      },
    });
    engine = started.engine;
    closers.push(started.close);
    const timers = await listen(started.port, "/ws/alerts");
    await started.engine.saveTimer({
      name: "Hold",
      enabled: true,
      filePaths: [wav],
      delayMinutes: 0,
      minMinutes: 0,
      maxMinutes: 0,
    });
    started.engine.setLive(true);
    await delay(50);
    release();
    await delay(30);
    expect(timers.plays).toEqual([]);
    expect(started.engine.snapshot().live).toBe(false);
  });

  it("does not play when every file is missing, and Test stays in the app", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-missing-"));
    const wav = path.join(dir, "one.wav");
    fs.writeFileSync(wav, buildChimeWav());
    const started = await start(dir);
    closers.push(started.close);
    const timers = await listen(started.port, "/ws/alerts");
    const saved = await started.engine.saveTimer({
      name: "Empty",
      enabled: true,
      filePaths: [path.join(dir, "nope.wav")],
      delayMinutes: 0.01,
      minMinutes: 0.01,
      maxMinutes: 0.01,
    });
    expect(saved.timers[0]?.playable).toBe(false);
    started.engine.setLive(true);
    await delay(1_500);
    expect(timers.plays).toEqual([]);
    expect(started.log.lines.some((line) => line.includes("reason") && line.includes("missing"))).toBe(true);
    started.engine.setLive(false);
    const withFile = await started.engine.saveTimer({
      id: saved.timers[0]?.id,
      name: "Empty",
      enabled: false,
      filePaths: [wav],
      delayMinutes: 5,
      minMinutes: 1,
      maxMinutes: 5,
    });
    const before = timers.plays.length;
    await started.engine.test(withFile.timers[0]?.id ?? "");
    const local = started.events.filter((event) => event.type === "sound-timer-play");
    expect(local).toHaveLength(1);
    if (local[0]?.type !== "sound-timer-play") throw new Error("missing test play");
    expect(local[0].volume).toBe(0.7);
    expect(local[0].mime).toBe("audio/wav");
    expect(timers.plays.length).toBe(before);
  });

  it("plays an ID3v2 MP3 from Test in the app and from a live timer on the alerts overlay", async () => {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "audio", "id3v2.mp3");
    const bytes = fs.readFileSync(file);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-id3-"));
    const started = await start(dir);
    closers.push(started.close);
    const alerts = await listen(started.port, "/ws/alerts");
    await started.engine.saveAudio({ volume: 0.35 });
    const saved = await started.engine.saveTimer({
      name: "Tagged",
      enabled: true,
      filePaths: [file],
      delayMinutes: 0.01,
      minMinutes: 0.01,
      maxMinutes: 0.01,
    });
    expect(saved.timers[0]?.playable).toBe(true);
    expect(saved.overlayUrl).toBe(`http://127.0.0.1:${started.port}/overlay/alerts`);
    await started.engine.test(saved.timers[0]?.id ?? "");
    const local = started.events.filter((event) => event.type === "sound-timer-play");
    expect(local).toHaveLength(1);
    if (local[0]?.type !== "sound-timer-play") throw new Error("missing test play");
    expect(local[0].mime).toBe("audio/mpeg");
    expect(local[0].volume).toBe(0.35);
    expect(Buffer.from(local[0].audioBase64, "base64")).toEqual(bytes);
    expect(alerts.plays).toEqual([]);

    started.engine.setLive(true);
    const body = await alerts.nextPlay();
    const frame = JSON.parse(body) as { type: string; volume: number; id: string };
    expect(frame.type).toBe("sound-timer-play");
    expect(frame.volume).toBe(0.35);
    const media = await fetch(`http://127.0.0.1:${started.port}/overlay/timer-sound/${frame.id}`);
    expect(media.status).toBe(200);
    expect(media.headers.get("content-type")).toBe("audio/mpeg");
    expect(Buffer.from(await media.arrayBuffer())).toEqual(bytes);
    started.engine.setLive(false);
  });

  it("plays Test in the app and does not send it to the alerts overlay", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-local-"));
    const wav = path.join(dir, "one.wav");
    fs.writeFileSync(wav, buildChimeWav());
    const started = await start(dir);
    closers.push(started.close);
    const alerts = await listen(started.port, "/ws/alerts");
    const saved = await started.engine.saveAudio({ volume: 0.25 });
    const row = await started.engine.saveTimer({
      name: "Local",
      enabled: true,
      filePaths: [wav],
      delayMinutes: 1,
      minMinutes: 1,
      maxMinutes: 1,
    });
    await started.engine.test(row.timers[0]?.id ?? "");
    const local = started.events.filter((event) => event.type === "sound-timer-play");
    expect(local).toHaveLength(1);
    if (local[0]?.type !== "sound-timer-play") throw new Error("missing test play");
    expect(local[0].volume).toBe(0.25);
    expect(saved.volume).toBe(0.25);
    await delay(30);
    expect(alerts.plays).toEqual([]);
  });

  it("stops a playing clip in the app and on the overlay when that timer is switched off, the desk goes offline, or the desk quits", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-stop-"));
    const wav = path.join(dir, "one.wav");
    fs.writeFileSync(wav, buildChimeWav());
    const started = await start(dir);
    closers.push(started.close);
    const alerts = await listen(started.port, "/ws/alerts");
    const playing = await started.engine.saveTimer({
      name: "Clip",
      enabled: true,
      filePaths: [wav],
      delayMinutes: 0,
      minMinutes: 0,
      maxMinutes: 0,
    });
    const other = await started.engine.saveTimer({
      name: "Other",
      enabled: true,
      filePaths: [wav],
      delayMinutes: 5,
      minMinutes: 1,
      maxMinutes: 5,
    });
    const id = playing.timers.find((timer) => timer.name === "Clip")?.id ?? "";
    const otherId = other.timers.find((timer) => timer.name === "Other")?.id ?? "";
    await started.engine.test(id);
    const before = started.events.filter((event) => event.type === "sound-timer-stop").length;
    await started.engine.saveTimer({
      id: otherId,
      name: "Other",
      enabled: false,
      filePaths: [wav],
      delayMinutes: 5,
      minMinutes: 1,
      maxMinutes: 5,
    });
    expect(started.events.filter((event) => event.type === "sound-timer-stop")).toHaveLength(before);
    const otherStop = JSON.parse(await alerts.nextStop()) as { type: string; timerId?: string };
    expect(otherStop).toEqual({ type: "sound-timer-stop", timerId: otherId });

    const switchedOff = alerts.nextStop();
    await started.engine.saveTimer({
      id,
      name: "Clip",
      enabled: false,
      filePaths: [wav],
      delayMinutes: 0,
      minMinutes: 0,
      maxMinutes: 0,
    });
    expect(started.events.filter((event) => event.type === "sound-timer-stop").length).toBe(before + 1);
    expect(JSON.parse(await switchedOff)).toEqual({ type: "sound-timer-stop", timerId: id });
    expect(alerts.plays).toEqual([]);

    await started.engine.deleteTimer(otherId);
    const removed = JSON.parse(await alerts.nextStop()) as { type: string; timerId?: string };
    expect(removed).toEqual({ type: "sound-timer-stop", timerId: otherId });
    expect(started.events.filter((event) => event.type === "sound-timer-stop").length).toBe(before + 1);

    await started.engine.saveTimer({
      id,
      name: "Clip",
      enabled: true,
      filePaths: [wav],
      delayMinutes: 0,
      minMinutes: 0,
      maxMinutes: 0,
    });
    started.engine.setLive(true);
    const body = await alerts.nextPlay();
    const frame = JSON.parse(body) as { type: string; timerId?: string };
    expect(frame.type).toBe("sound-timer-play");
    expect(frame.timerId).toBe(id);
    const offline = alerts.nextStop();
    started.engine.setLive(false);
    const offlineFrame = JSON.parse(await offline) as { type: string; timerId?: string };
    expect(offlineFrame).toEqual({ type: "sound-timer-stop" });
    expect(started.events.filter((event) => event.type === "sound-timer-stop").length).toBe(before + 2);

    await started.engine.test(id);
    const beforeQuit = started.events.filter((event) => event.type === "sound-timer-stop").length;
    started.engine.stop();
    expect(started.events.filter((event) => event.type === "sound-timer-stop").length).toBe(beforeQuit + 1);
  });

  it("adds timer playback to the alerts page without a second overlay", () => {
    const alerts = buildAlertsPage("0.18.0").html;
    expect(alerts).toContain('if (message.type === "sound-timer-play") playTimerAudio(message);');
    expect(alerts).toContain('if (message.type === "sound-timer-stop") stopTimerAudio(message.timerId);');
    expect(alerts).toContain("item.timerId !== timerId");
    expect(alerts).toContain('"/overlay/timer-sound/"');
    expect(alerts).toContain('if (message.type === "alert-play" && message.job) play(message.job);');
    expect(alerts).toContain('if (message.type === "action-sound") playActionSound(message);');
    expect(alerts).not.toContain("/overlay/sound-timers");
    expect(alerts).not.toContain("/ws/sound-timers");
  });
});

describe("sound timer tab", () => {
  it("shows the pool, the waits, a missing-file warning, and the alerts source", () => {
    const html = renderToStaticMarkup(createElement(SoundTimersView, { state: sample(), onChange: () => undefined }));
    expect(html).toContain("Sound timers");
    expect(html).not.toContain("Background sounds");
    expect(html).toContain('data-testid="sound-timer-live"');
    expect(html).toContain("Not live");
    expect(html).toContain("Farts");
    expect(html).toContain("Add sound");
    expect(html).toContain("Browse");
    expect(html).toContain("Not on disk");
    expect(html).toContain("None of these files are on disk, so this timer will not play.");
    expect(html).toContain('data-testid="test-sound-timer"');
    expect(html).toContain("Delay after a sound");
    expect(html).toContain("Random wait minimum");
    expect(html).toContain("Random wait maximum");
    expect(html).toContain("Sounds are 6 to 10 minutes apart.");
    expect(html).toContain("Timers play only while you are live.");
    expect(html).toContain("Not on stream yet.");
    expect(html).not.toContain("http://127.0.0.1:4777/overlay");
    expect(html).not.toContain("/overlay/sound-timers");
    expect(html).not.toContain("browser source, separate");
    expect(html).not.toContain("one OBS browser source");
    expect(html).toContain("Sound timer volume is on Overlay → Audio.");
    expect(html).toContain('data-testid="sound-timer-open-audio"');
    expect(html).not.toContain('data-testid="sound-timer-volume"');
    expect(html).not.toContain("Output device");
    expect(html).toContain("On");
    const off = renderToStaticMarkup(createElement(SoundTimersView, {
      state: { ...sample(), live: true, timers: [{ ...sample().timers[0]!, enabled: false, playable: true, files: [{ path: "/sounds/a.wav", exists: true }] }] },
      onChange: () => undefined,
    }));
    expect(off).toContain(">Live<");
    expect(off).not.toContain("None of these files are on disk");
  });
});

function sample(): SoundTimersSnapshot {
  return {
    volume: 0.7,
    overlayUrl: "http://127.0.0.1:4777/overlay/alerts",
    overlayCount: 0,
    live: false,
    refused: false,
    message: "",
    timers: [{
      id: "t1",
      name: "Farts",
      enabled: true,
      delayMs: FIVE,
      minMs: ONE,
      maxMs: FIVE,
      files: [{ path: "/sounds/missing.wav", exists: false }],
      playable: false,
      issue: "",
    }],
  };
}

async function start(dir: string, extra: { readFile?: (filePath: string) => Promise<{ mime: string; bytes: Buffer }> } = {}) {
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  const port = await server.start(0);
  const events: WithoutSeq<AppEvent>[] = [];
  const engine = new SoundTimerEngine({
    dir,
    server,
    log,
    emit: (event) => {
      events.push(event);
    },
    random: () => 0,
    readFile: extra.readFile,
  });
  engine.start();
  return {
    engine,
    port,
    events,
    log,
    close: async () => {
      engine.stop();
      await server.stop();
    },
  };
}

function listen(port: number, socketPath: string): Promise<{
  plays: string[];
  nextPlay: () => Promise<string>;
  nextStop: () => Promise<string>;
}> {
  const plays: string[] = [];
  const stops: string[] = [];
  let waitingPlay: ((value: string) => void) | null = null;
  let waitingStop: ((value: string) => void) | null = null;
  const socket = new WebSocket(`ws://127.0.0.1:${port}${socketPath}?ticket=${authSigner.mintSocketTicket("alerts")}`);
  socket.addEventListener("message", (event) => {
    const body = String(event.data);
    if (body.includes('"sound-timer-play"')) {
      deliver(body, plays, waitingPlay, (next) => {
        waitingPlay = next;
      });
      return;
    }
    if (!body.includes('"sound-timer-stop"')) return;
    deliver(body, stops, waitingStop, (next) => {
      waitingStop = next;
    });
  });
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => {
      resolve({
        plays,
        nextPlay: () => nextFrame(plays, (done) => {
          waitingPlay = done;
        }),
        nextStop: () => nextFrame(stops, (done) => {
          waitingStop = done;
        }),
      });
    });
    socket.addEventListener("error", () => reject(new Error(`socket ${socketPath} failed`)));
  });
}

function deliver(
  body: string,
  frames: string[],
  waiting: ((value: string) => void) | null,
  setWaiting: (next: ((value: string) => void) | null) => void,
): void {
  if (waiting) {
    setWaiting(null);
    waiting(body);
    return;
  }
  frames.push(body);
}

function nextFrame(frames: string[], wait: (done: (value: string) => void) => void): Promise<string> {
  const existing = frames[0];
  if (existing) {
    frames.shift();
    return Promise.resolve(existing);
  }
  return new Promise((done) => {
    wait(done);
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 4_000) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
