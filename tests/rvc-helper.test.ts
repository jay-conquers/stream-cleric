import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CharacterVoices } from "../src/main/tts/character-voices";
import { CharacterVoiceService } from "../src/main/tts/character-voice-service";
import {
  RVC_BREAKER_NOTE,
  RVC_RELEASE_MS,
  RVC_INSPECT_WARM_MS,
  RVC_SLOW_NOTE,
  RvcHelper,
  lineBudgetMs,
  openRvcProcess,
  pathIsInside,
  rvcHelperScript,
  rvcThreadCap,
  wavDurationSec,
  type RvcSession,
} from "../src/main/tts/rvc-helper";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("character voice helper", () => {
  it("uses the plan's line budget and reads a pcm wav", () => {
    expect(lineBudgetMs(4)).toBe(10_000);
    expect(lineBudgetMs(6)).toBe(12_000);
    expect(lineBudgetMs(20)).toBe(30_000);
    expect(rvcThreadCap(1)).toBe("1");
    expect(rvcThreadCap(8)).toBe("2");
    expect(rvcThreadCap(3)).toBe("1");
    const wav = pcmWav(16000, 16000);
    expect(wavDurationSec(wav)).toBe(1);
    expect(wavDurationSec(Buffer.from("nope"))).toBeNull();
  });

  it("keeps paths inside the folder and refuses a symlink that leaves it", () => {
    const dir = tempDir();
    const root = path.join(dir, "voices");
    const outside = path.join(dir, "outside.txt");
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, "Name.pth"), "voice");
    fs.writeFileSync(outside, "nope");
    expect(pathIsInside(root, path.join(root, "Name.pth"))).toBe(true);
    expect(pathIsInside(root, outside)).toBe(false);
    expect(pathIsInside(root, path.join(root, "..", "outside.txt"))).toBe(false);
    fs.symlinkSync(outside, path.join(root, "link.pth"));
    expect(pathIsInside(root, path.join(root, "link.pth"))).toBe(false);
    const real = path.join(dir, "real-tmp");
    const link = path.join(dir, "link-tmp");
    fs.mkdirSync(real);
    fs.symlinkSync(real, link);
    const missing = path.join(link, "stream-cleric-rvc-out-1-2-3.wav");
    expect(pathIsInside(link, missing)).toBe(true);
    expect(pathIsInside(real, missing)).toBe(true);
    expect(pathIsInside(link, path.join(dir, "nope.wav"))).toBe(false);
  });

  it("serializes requests, restarts once, then backs off", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    const held = new Scripted("ok");
    held.hold = true;
    let opened = 0;
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        return opened === 1 ? held : new Scripted("ok");
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    const againOut = path.join(tmp, "stream-cleric-rvc-out-1-2-4.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    const first = helper.convert(request(model, input, output, 40));
    const second = helper.convert(request(model, input, againOut, 0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(held.payloads).toHaveLength(1);
    held.hold = false;
    held.release();
    await expect(first).resolves.toMatchObject({ ok: true, device: "cpu" });
    await expect(second).resolves.toMatchObject({ ok: true });
    expect(held.payloads[0]?.pitch).toBe(12);
    expect(opened).toBe(1);

    const other = path.join(voices, "Other.pth");
    fs.writeFileSync(other, "other");
    const otherOut = path.join(tmp, "stream-cleric-rvc-out-1-2-5.wav");
    const switched = await helper.convert(request(other, input, otherOut, -4));
    expect(switched).toMatchObject({ ok: true });
    expect(opened).toBe(1);

    opened = 0;
    const crashing = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        return new Scripted(opened < 3 ? "die" : "ok");
      },
    });
    const crashed = await crashing.convert(request(model, input, output, 0));
    expect(crashed).toMatchObject({ ok: false, code: "internal" });
    expect(opened).toBe(2);
    const during = await crashing.convert(request(model, input, output, 0));
    expect(during).toMatchObject({ ok: false, code: "internal" });
    expect(opened).toBe(2);
    crashing.close();
    helper.close();
  });

  it("opens the circuit breaker after two slow lines and releases the engine when idle", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    let now = 1_000;
    let opened = 0;
    const sessions: Scripted[] = [];
    const clock = new ManualClock(() => now, (value) => {
      now = value;
    });
    const helper = new RvcHelper({
      now: () => now,
      schedule: (ms, fn) => clock.schedule(ms, fn),
      releaseMs: RVC_RELEASE_MS,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        // The first two sessions warm and then stall converts; later ones
        // answer again so the test can show the pause ending.
        const session = new Scripted("hang", { hangOps: opened <= 2 ? ["convert"] : [] });
        sessions.push(session);
        return session;
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    const slow = { ...request(model, input, output, 0), timeoutMs: 20 };
    // A warm voice's slow lines count. A cold one's do not (same test below).
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
    // The stalled read dropped the session, models and all: warm again.
    expect(helper.isWarmed(model)).toBe(false);
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
    expect(helper.bypassed()).toBe(true);
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_BREAKER_NOTE });
    expect(opened).toBe(2);
    now += 2 * 60 * 1000 + 1;
    expect(helper.bypassed()).toBe(false);
    expect(await helper.convert(slow)).toMatchObject({ ok: true });
    clock.advance(RVC_RELEASE_MS + 1);
    expect(sessions.at(-1)?.closed).toBe(true);
    helper.close();
  });

  it("warms each voice once per session and forgets them when the session drops", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "One.pth");
    const other = path.join(voices, "Two.pth");
    fs.writeFileSync(model, "voice");
    fs.writeFileSync(other, "voice");
    let now = 1_000;
    const clock = new ManualClock(
      () => now,
      (value) => {
        now = value;
      },
    );
    const sessions: Scripted[] = [];
    const helper = new RvcHelper({
      now: () => now,
      schedule: (ms, fn) => clock.schedule(ms, fn),
      releaseMs: 1_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        const session = new Scripted("ok");
        sessions.push(session);
        return session;
      },
    });
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    expect(helper.isWarmed(model)).toBe(true);
    expect(sessions[0]?.payloads.map((item) => item.op)).toEqual(["warmup"]);
    // A second trigger for a warm voice does not queue another warm-up.
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.payloads).toHaveLength(1);
    // The engine keeps up to three voices loaded: a second voice warms on the same session.
    await expect(helper.warmup(other, "")).resolves.toMatchObject({ ok: true });
    expect(helper.isWarmed(other)).toBe(true);
    expect(sessions[0]?.payloads.map((item) => item.op)).toEqual(["warmup", "warmup"]);
    // A voice outside the folder is refused like an inspection is.
    await expect(helper.warmup(path.join(dir, "outside.pth"), "")).resolves.toMatchObject({ ok: false, code: "model" });
    // The release stop drops the session, models and all: every voice is cold again.
    clock.advance(1_001);
    expect(sessions[0]?.closed).toBe(true);
    expect(helper.isWarmed(model)).toBe(false);
    expect(helper.isWarmed(other)).toBe(false);
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    expect(sessions).toHaveLength(2);
    expect(sessions[1]?.payloads.map((item) => item.op)).toEqual(["warmup"]);
    helper.close();
  });

  it("evicts one voice but keeps the engine and the other voices warm", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const one = path.join(voices, "One.pth");
    const two = path.join(voices, "Two.pth");
    fs.writeFileSync(one, "voice");
    fs.writeFileSync(two, "voice");
    const sessions: Scripted[] = [];
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        const session = new Scripted("ok");
        sessions.push(session);
        return session;
      },
    });
    await expect(helper.warmup(one, "")).resolves.toMatchObject({ ok: true });
    await expect(helper.warmup(two, "")).resolves.toMatchObject({ ok: true });
    await expect(helper.evict(one)).resolves.toMatchObject({ ok: true });
    expect(helper.isWarmed(one)).toBe(false);
    expect(helper.isWarmed(two)).toBe(true);
    expect(helper.running()).toBe(true);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.payloads.map((item) => item.op)).toEqual(["warmup", "warmup", "evict"]);
    // Evicting what is not loaded is a no-op success; the session stays up.
    await expect(helper.evict(one)).resolves.toMatchObject({ ok: true });
    expect(helper.running()).toBe(true);
    // A voice outside the folder is refused like the other ops.
    await expect(helper.evict(path.join(dir, "outside.pth"))).resolves.toMatchObject({ ok: false, code: "model" });
    helper.close();
  });

  it("keeps one resident voice and drops a stand-in once it is warm", async () => {
    const made = await freshService(tempDir(), "Narrator");
    const folder = path.join(path.dirname(made.tmp), "voices");
    const narrator = path.join(folder, "Narrator.pth");
    const robot = path.join(folder, "Robot.pth");
    fs.writeFileSync(robot, voiceZip());
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(robot, old, old);
    await made.registry.rescan();
    const sessions: Scripted[] = [];
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => folder,
      tmpDir: () => made.tmp,
      open: () => {
        const session = new Scripted("ok");
        sessions.push(session);
        return session;
      },
    });
    const service = new CharacterVoiceService(made.registry, helper, () => Date.now(), () => made.tmp);
    // The Speech selection is resident: exactly that voice is warmed.
    await service.warmResident("Narrator");
    expect(service.residentVoice()).toBe("Narrator");
    expect(sessions[0]?.payloads.map((item) => item.op)).toEqual(["inspect", "warmup"]);
    expect(sessions[0]?.payloads[1]?.model).toBe(narrator);
    expect(helper.isWarmed(narrator)).toBe(true);
    // A different resident replaces it, and only then is the old one evicted.
    await service.warmResident("Robot");
    expect(service.residentVoice()).toBe("Robot");
    expect(sessions[0]?.payloads.map((item) => item.op)).toEqual(["inspect", "warmup", "inspect", "warmup", "evict"]);
    expect(sessions[0]?.payloads[4]?.model).toBe(narrator);
    expect(helper.isWarmed(narrator)).toBe(false);
    expect(helper.isWarmed(robot)).toBe(true);
    expect(helper.running()).toBe(true);
    // With no Speech selection, the stand-in warms and is dropped: engine hot,
    // no voice resident.
    const standInSessions: Scripted[] = [];
    const standIn = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => folder,
      tmpDir: () => made.tmp,
      open: () => {
        const session = new Scripted("ok");
        standInSessions.push(session);
        return session;
      },
    });
    const standInService = new CharacterVoiceService(made.registry, standIn, () => Date.now(), () => made.tmp);
    await standInService.warmStandIn("Robot");
    expect(standInSessions[0]?.payloads.map((item) => item.op)).toEqual(["warmup", "evict"]);
    expect(standInSessions[0]?.payloads[1]?.model).toBe(robot);
    expect(standIn.isWarmed(robot)).toBe(false);
    expect(standIn.running()).toBe(true);
    expect(standInService.residentVoice()).toBe("");
    made.registry.stop();
    helper.close();
    standIn.close();
  });

  it("releases the warm engine after an hour without a line, and only a line restarts it", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    let now = 1_000;
    const clock = new ManualClock(
      () => now,
      (value) => {
        now = value;
      },
    );
    const sessions: Scripted[] = [];
    const helper = new RvcHelper({
      now: () => now,
      schedule: (ms, fn) => clock.schedule(ms, fn),
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        const session = new Scripted("ok");
        sessions.push(session);
        return session;
      },
    });
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    const first = sessions[0]!;
    clock.advance(RVC_RELEASE_MS - 1);
    expect(first.closed).toBe(false);
    // An inspection does not restart the clock: one more millisecond releases.
    await expect(helper.inspect(model, "", 1_000)).resolves.toMatchObject({ ok: true });
    clock.advance(1);
    expect(first.closed).toBe(true);
    expect(helper.running()).toBe(false);
    // A conversion restarts the clock from its own completion.
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    const second = sessions[1]!;
    clock.advance(RVC_RELEASE_MS - 5_000);
    await expect(helper.convert(request(model, input, output, 0))).resolves.toMatchObject({ ok: true });
    clock.advance(RVC_RELEASE_MS - 1);
    expect(second.closed).toBe(false);
    clock.advance(1);
    expect(second.closed).toBe(true);
    helper.close();
  });

  it("keeps a line's budget clock stopped while its voice is warming", async () => {
    const made = await freshService(tempDir(), "Narrator");
    let now = 1_000;
    const seen: number[] = [];
    let started = false;
    let release: (value: { ok: true }) => void = () => undefined;
    const warm = new Promise<{ ok: true }>((resolve) => {
      release = resolve;
    });
    const helper = {
      bypassed: () => false,
      missedBudget() {},
      inspect: async () => ({ ok: true as const, sr: 40000, version: "v2" as const, f0: true, indexOk: true }),
      warmup: () => {
        started = true;
        return warm;
      },
      whenWarming: () => warm.then(() => undefined),
      evict: async () => ({ ok: true as const }),
      convert: async (input: { timeoutMs: number; output: string }) => {
        seen.push(input.timeoutMs);
        fs.writeFileSync(input.output, pcmWav(800, 40000));
        return { ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false };
      },
    } as unknown as RvcHelper;
    const service = new CharacterVoiceService(made.registry, helper, () => now, () => made.tmp);
    void service.warmInspection("Narrator");
    for (let i = 0; i < 100 && !started; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(started).toBe(true);
    const pending = service.convert(pcmWav(16000, 16000), "Narrator", 0);
    // Two minutes pass while the warm-up runs. They are not the line's cost.
    now += 120_000;
    release({ ok: true });
    const converted = await pending;
    expect("wav" in converted).toBe(true);
    expect(seen).toEqual([lineBudgetMs(1)]);
    made.registry.stop();
  });

  it("gives a line its full budget when the warm-up failed", async () => {
    const made = await freshService(tempDir(), "Narrator");
    let now = 2_000;
    const seen: number[] = [];
    let started = false;
    let release: (value: { ok: false; code: "model"; message: string }) => void = () => undefined;
    const warm = new Promise<{ ok: false; code: "model"; message: string }>((resolve) => {
      release = resolve;
    });
    const helper = {
      bypassed: () => false,
      missedBudget() {},
      inspect: async () => ({ ok: true as const, sr: 40000, version: "v2" as const, f0: true, indexOk: true }),
      warmup: () => {
        started = true;
        return warm;
      },
      whenWarming: () => warm.then(() => undefined),
      evict: async () => ({ ok: true as const }),
      convert: async (input: { timeoutMs: number; output: string }) => {
        seen.push(input.timeoutMs);
        fs.writeFileSync(input.output, pcmWav(800, 40000));
        return { ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false };
      },
    } as unknown as RvcHelper;
    const service = new CharacterVoiceService(made.registry, helper, () => now, () => made.tmp);
    void service.warmInspection("Narrator");
    for (let i = 0; i < 100 && !started; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(started).toBe(true);
    const pending = service.convert(pcmWav(16000, 16000), "Narrator", 0);
    now += 120_000;
    release({ ok: false, code: "model", message: "That character voice could not be read." });
    const converted = await pending;
    expect("wav" in converted).toBe(true);
    // The failed warm-up leaves the line a full attempt, not a burned budget.
    expect(seen).toEqual([lineBudgetMs(1)]);
    made.registry.stop();
  });

  it("keeps cold misses off the breaker and lets warm misses trip it", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    let opened = 0;
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        return new Scripted("hang", { hangOps: ["convert"] });
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    const slow = { ...request(model, input, output, 0), timeoutMs: 20 };
    // Cold: the models were never loaded, so two slow converts are not misses.
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
    expect(helper.bypassed()).toBe(false);
    expect(opened).toBe(2);
    // Warm: the same slow convert counts, and its drop forgets the warm-up.
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
    expect(helper.bypassed()).toBe(false);
    expect(helper.isWarmed(model)).toBe(false);
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
    expect(helper.bypassed()).toBe(true);
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_BREAKER_NOTE });
    expect(opened).toBe(4);
    helper.close();
  });

  it("does not count a failed warm-up as a miss and retries it on the next trigger", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    const sessions: Scripted[] = [];
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        const session = new Scripted("hang", { hangOps: ["convert"], failWarmup: true });
        sessions.push(session);
        return session;
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    const slow = { ...request(model, input, output, 0), timeoutMs: 20 };
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: false, code: "model" });
    expect(helper.isWarmed(model)).toBe(false);
    // The failure is not remembered: the next trigger runs the warm-up again.
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: false, code: "model" });
    expect(sessions[0]?.payloads.map((item) => item.op)).toEqual(["warmup", "warmup"]);
    // And the voice stays cold, so its slow lines never move the breaker.
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
    expect(await helper.convert(slow)).toMatchObject({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
    expect(helper.bypassed()).toBe(false);
    helper.close();
  });

  it("ignores a service-level missed budget for a voice that is not warm", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => new Scripted("ok"),
    });
    helper.missedBudget(model);
    helper.missedBudget(model);
    expect(helper.bypassed()).toBe(false);
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    helper.missedBudget(model);
    expect(helper.bypassed()).toBe(false);
    helper.missedBudget(model);
    expect(helper.bypassed()).toBe(true);
    helper.close();
  });

  it("keeps the session and its warmed voices through a breaker pause", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "One.pth");
    const other = path.join(voices, "Two.pth");
    fs.writeFileSync(model, "voice");
    fs.writeFileSync(other, "voice");
    let opened = 0;
    const sessions: Scripted[] = [];
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        const session = new Scripted("ok");
        sessions.push(session);
        return session;
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    // A line whose inspection burns the budget reports its miss at the
    // service layer; it never touches the helper's session.
    helper.missedBudget(model);
    helper.missedBudget(model);
    expect(helper.bypassed()).toBe(true);
    // The pause gates new conversions, not warmth: the loaded voice stays.
    expect(helper.running()).toBe(true);
    expect(helper.isWarmed(model)).toBe(true);
    expect(await helper.convert(request(model, input, output, 0))).toMatchObject({ ok: false, code: "slow", message: RVC_BREAKER_NOTE });
    expect(opened).toBe(1);
    expect(helper.running()).toBe(true);
    expect(helper.isWarmed(model)).toBe(true);
    // A warm-up is not a line, so it still runs during the pause.
    await expect(helper.warmup(other, "")).resolves.toMatchObject({ ok: true });
    expect(helper.isWarmed(other)).toBe(true);
    expect(sessions[0]?.payloads.map((item) => item.op)).toEqual(["warmup", "warmup"]);
    helper.close();
  });

  it("talks to the fake helper over stdin and kills the process group", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    let pid = 0;
    const helper = new RvcHelper({
      command: process.execPath,
      script: path.join(process.cwd(), "tests", "fixtures", "rvc-fake-helper.mjs"),
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: (command, args, env) => {
        const session = openRvcProcess(command, args, env);
        pid = session?.pid ?? 0;
        return session;
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-4-5-6.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-4-5-6.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    const inspected = await helper.inspect(model, "", 2_000);
    expect(inspected).toMatchObject({ ok: true, sr: 40000, version: "v2", f0: true });
    await expect(helper.warmup(model, "")).resolves.toMatchObject({ ok: true });
    expect(helper.isWarmed(model)).toBe(true);
    const converted = await helper.convert(request(model, input, output, 1));
    expect(converted).toMatchObject({ ok: true, device: "cpu" });
    expect(fs.existsSync(output)).toBe(true);
    expect(helper.logTail().join("\n")).toContain("helper log");
    helper.close();
    expect(pid).toBeGreaterThan(0);
    await expect(waitDead(pid)).resolves.toBe(true);
  });

  it("skips a long CPU retry when the line's budget is already spent", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "oom-budget.pth");
    fs.writeFileSync(model, "voice");
    const helper = new RvcHelper({
      command: process.execPath,
      script: path.join(process.cwd(), "tests", "fixtures", "rvc-fake-helper.mjs"),
      voicesDir: () => voices,
      tmpDir: () => tmp,
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-7-8-9.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-7-8-9.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    // Warm the helper first: this test pins the helper-side CPU-retry skip
    // against budgetMs, not startup timing. Startup is charged to the line
    // budget since audit 05-M2 and is covered by the delayed-ready test.
    await expect(helper.inspect(model, "", 5_000)).resolves.toMatchObject({ ok: true });
    const started = Date.now();
    const tight = await helper.convert({ ...request(model, input, output, 0), timeoutMs: 900 });
    expect(tight).toMatchObject({ ok: false, code: "oom" });
    expect(Date.now() - started).toBeLessThan(850);
    const slowStarted = Date.now();
    const wide = await helper.convert({ ...request(model, input, output, 0), timeoutMs: 5_000 });
    expect(wide).toMatchObject({ ok: false, code: "oom" });
    expect(Date.now() - slowStarted).toBeGreaterThan(700);
    helper.close();
  });

  it("converts through the service without spawning for a scan, and cleans temp wavs", async () => {
    const dir = tempDir();
    const folder = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(folder);
    fs.mkdirSync(tmp);
    const model = path.join(folder, "Narrator.pth");
    fs.writeFileSync(model, voiceZip());
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(model, old, old);
    const stale = path.join(tmp, "stream-cleric-rvc-in-9-9-1.wav");
    const fresh = path.join(tmp, "stream-cleric-rvc-out-9-9-2.wav");
    fs.writeFileSync(stale, "old");
    fs.writeFileSync(fresh, "new");
    fs.utimesSync(stale, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
    let opened = 0;
    const scripted = new Scripted("ok");
    const registry = new CharacterVoices({
      settings: () => ({ characterVoice: "", characterVoicesDir: folder }),
      cacheFile: path.join(dir, "character-voices.json"),
    });
    const helper = new RvcHelper({
      voicesDir: () => folder,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        return scripted;
      },
    });
    const service = new CharacterVoiceService(registry, helper, () => Date.now(), () => tmp);
    await registry.rescan();
    expect(opened).toBe(0);
    expect(registry.view().voices[0]?.status).toBe("needs-setup");
    await expect(service.convert(pcmWav(800, 16000), "missing", 0)).resolves.toMatchObject({ ok: false, code: "model" });
    expect(opened).toBe(0);
    const converted = await service.convert(pcmWav(16000, 16000), "Narrator", 30, 2);
    expect(opened).toBe(1);
    expect("wav" in converted && converted.wav.length).toBeGreaterThan(44);
    expect(scripted.payloads.map((item) => item.op)).toEqual(["inspect", "convert"]);
    expect(scripted.payloads[1]?.pitch).toBe(12);
    expect(scripted.payloads[1]?.indexRate).toBe(1);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.readdirSync(tmp).filter((name) => name.includes("stream-cleric-rvc-in-") && name !== path.basename(fresh))).toEqual([]);
    const cache = JSON.parse(fs.readFileSync(path.join(dir, "character-voices.json"), "utf8")) as {
      voices: Record<string, { sr?: number; status?: string }>;
    };
    expect(cache.voices.Narrator?.sr).toBe(40000);
    expect(cache.voices.Narrator?.status).toBe("needs-setup");
    expect(registry.view().voices.find((voice) => voice.id === "Narrator")?.status).toBe("needs-setup");
    registry.stop();
    helper.close();
  });

  it("reuses a stored inspection until the voice files change", async () => {
    const dir = tempDir();
    const folder = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(folder);
    fs.mkdirSync(tmp);
    const model = path.join(folder, "Narrator.pth");
    fs.writeFileSync(model, voiceZip());
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(model, old, old);
    const scripted = new Scripted("ok");
    const registry = new CharacterVoices({
      settings: () => ({ characterVoice: "", characterVoicesDir: folder }),
      cacheFile: path.join(dir, "character-voices.json"),
    });
    const helper = new RvcHelper({
      voicesDir: () => folder,
      tmpDir: () => tmp,
      open: () => scripted,
    });
    const service = new CharacterVoiceService(registry, helper, () => Date.now(), () => tmp);
    await registry.rescan();
    await service.convert(pcmWav(16000, 16000), "Narrator", 0);
    await service.convert(pcmWav(16000, 16000), "Narrator", 0);
    expect(scripted.payloads.map((item) => item.op)).toEqual(["inspect", "convert", "convert"]);
    // Pairing an index changes the identity the inspection was stored
    // against, so the helper looks again and the convert uses the index.
    const index = path.join(folder, "Narrator.index");
    fs.writeFileSync(index, Buffer.alloc(64, 3));
    fs.utimesSync(index, old, old);
    await service.convert(pcmWav(16000, 16000), "Narrator", 0);
    expect(scripted.payloads.map((item) => item.op)).toEqual(["inspect", "convert", "convert", "inspect", "convert"]);
    expect(scripted.payloads[4]?.index).toBe(index);
    registry.stop();
    helper.close();
  });

  it("never sweeps a wav a conversion is still using", async () => {
    const dir = tempDir();
    const folder = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(folder);
    fs.mkdirSync(tmp);
    const model = path.join(folder, "Narrator.pth");
    fs.writeFileSync(model, voiceZip());
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(model, old, old);
    let now = Date.now();
    let releaseConvert: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseConvert = resolve;
    });
    let inputSeen = "";
    const helper = {
      bypassed: () => false,
      missedBudget() {},
      inspect: async () => ({ ok: true as const, sr: 40000, version: "v2" as const, f0: true, indexOk: true }),
      whenWarming: async () => undefined,
      warmup: async () => ({ ok: true as const }),
      convert: async (input: { input: string; output: string }) => {
        inputSeen = input.input;
        await gate;
        fs.writeFileSync(input.output, pcmWav(800, 40000));
        return { ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false };
      },
    } as unknown as RvcHelper;
    const registry = new CharacterVoices({
      settings: () => ({ characterVoice: "", characterVoicesDir: folder }),
      cacheFile: path.join(dir, "character-voices.json"),
    });
    const service = new CharacterVoiceService(registry, helper, () => now, () => tmp);
    await registry.rescan();
    const pending = service.convert(pcmWav(16000, 16000), "Narrator", 0);
    for (let i = 0; i < 200 && !inputSeen; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(inputSeen).not.toBe("");
    expect(fs.existsSync(inputSeen)).toBe(true);
    // A leftover from a crashed run, old enough to sweep.
    const stale = path.join(tmp, "stream-cleric-rvc-in-9-9-1.wav");
    fs.writeFileSync(stale, "old");
    fs.utimesSync(stale, new Date(now - 120_000), new Date(now - 120_000));
    // The clock jumps past the sweep threshold while the conversion is still
    // running. A warm-up sweep takes the leftover and leaves the live input.
    now += 120_000;
    void service.warmInspection("Narrator");
    for (let i = 0; i < 200 && fs.existsSync(stale); i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(inputSeen)).toBe(true);
    releaseConvert();
    const converted = await pending;
    expect("wav" in converted && converted.wav.length).toBeGreaterThan(44);
    registry.stop();
  });

  it("counts a missed line budget toward the pause", () => {
    const helper = new RvcHelper({ now: () => 1_000 });
    helper.missedBudget();
    expect(helper.bypassed()).toBe(false);
    helper.missedBudget();
    expect(helper.bypassed()).toBe(true);
    helper.close();
  });

  it("gives convert only the time inspect did not use, and a warmed voice the whole budget", async () => {
    const dir = tempDir();
    const folder = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(folder);
    fs.mkdirSync(tmp);
    const model = path.join(folder, "Narrator.pth");
    fs.writeFileSync(model, voiceZip());
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(model, old, old);
    let now = 1_000;
    const timeouts: number[] = [];
    let converts = 0;
    let misses = 0;
    const registry = new CharacterVoices({
      settings: () => ({ characterVoice: "", characterVoicesDir: folder }),
      cacheFile: path.join(dir, "character-voices.json"),
    });
    const helper = {
      bypassed: () => false,
      missedBudget() {
        misses += 1;
      },
      whenWarming: async () => undefined,
      warmup: async () => ({ ok: true as const }),
      inspect: async (_model: string, _index: string, timeoutMs: number) => {
        timeouts.push(timeoutMs);
        now += timeoutMs;
        return { ok: true as const, sr: 40000, version: "v2" as const, f0: true, indexOk: true };
      },
      convert: async (input: { timeoutMs: number }) => {
        converts += 1;
        timeouts.push(input.timeoutMs);
        return { ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false };
      },
    } as unknown as RvcHelper;
    const service = new CharacterVoiceService(registry, helper, () => now, () => tmp);
    await registry.rescan();
    const wav = pcmWav(16000, 16000);
    const slow = await service.convert(wav, "Narrator", 0);
    expect(slow).toMatchObject({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
    expect(converts).toBe(0);
    expect(misses).toBe(1);
    expect(timeouts).toEqual([lineBudgetMs(1)]);

    const warmed = await freshService(tempDir(), "Robot");
    const seen: number[] = [];
    const warmHelper = {
      bypassed: () => false,
      missedBudget() {},
      whenWarming: async () => undefined,
      warmup: async () => ({ ok: true as const }),
      inspect: async (_model: string, _index: string, timeoutMs: number) => {
        seen.push(timeoutMs);
        return { ok: true as const, sr: 40000, version: "v2" as const, f0: true, indexOk: true };
      },
      convert: async (input: { timeoutMs: number; output: string }) => {
        seen.push(input.timeoutMs);
        fs.writeFileSync(input.output, pcmWav(800, 40000));
        return { ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false };
      },
    } as unknown as RvcHelper;
    const warm = new CharacterVoiceService(warmed.registry, warmHelper, () => 5_000, () => warmed.tmp);
    await warm.warmInspection("Robot");
    expect(seen).toEqual([RVC_INSPECT_WARM_MS]);
    seen.length = 0;
    const converted = await warm.convert(pcmWav(16000, 16000), "Robot", 0);
    expect("wav" in converted && converted.wav.length).toBeGreaterThan(44);
    expect(seen).toEqual([lineBudgetMs(1)]);
    warmed.registry.stop();

    let splitNow = 2_000;
    const split: number[] = [];
    const splitMade = await freshService(tempDir(), "Host");
    const splitHelper = {
      bypassed: () => false,
      missedBudget() {},
      whenWarming: async () => undefined,
      warmup: async () => ({ ok: true as const }),
      inspect: async (_model: string, _index: string, timeoutMs: number) => {
        split.push(timeoutMs);
        splitNow += 9_000;
        return { ok: true as const, sr: 40000, version: "v2" as const, f0: true, indexOk: true };
      },
      convert: async (input: { timeoutMs: number; output: string }) => {
        split.push(input.timeoutMs);
        fs.writeFileSync(input.output, pcmWav(800, 40000));
        return { ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false };
      },
    } as unknown as RvcHelper;
    const splitService = new CharacterVoiceService(splitMade.registry, splitHelper, () => splitNow, () => splitMade.tmp);
    const splitResult = await splitService.convert(pcmWav(16000, 16000), "Host", 0);
    expect("wav" in splitResult).toBe(true);
    expect(split).toEqual([lineBudgetMs(1), lineBudgetMs(1) - 9_000]);
    splitMade.registry.stop();
    registry.stop();
  });

  it("inspects one voice once when the warm-up overlaps", async () => {
    const made = await freshService(tempDir(), "Narrator");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const helper = {
      bypassed: () => false,
      missedBudget() {},
      whenWarming: async () => undefined,
      warmup: async () => ({ ok: true as const }),
      inspect: async () => {
        calls += 1;
        await gate;
        return { ok: true as const, sr: 40000, version: "v2" as const, f0: true, indexOk: true };
      },
      convert: async () => ({ ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false }),
    } as unknown as RvcHelper;
    const service = new CharacterVoiceService(made.registry, helper, () => Date.now(), () => made.tmp);
    const first = service.warmInspection("Narrator");
    const second = service.warmInspection("Narrator");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
    release();
    await first;
    await second;
    expect(calls).toBe(1);
    made.registry.stop();
  });

  it("kicks the voice warm-up after a successful inspection, and only then", async () => {
    const made = await freshService(tempDir(), "Narrator");
    const calls: string[] = [];
    const helper = {
      bypassed: () => false,
      missedBudget() {},
      inspect: async () => ({ ok: true as const, sr: 40000, version: "v2" as const, f0: true, indexOk: true }),
      whenWarming: async () => undefined,
      warmup: async (model: string, index: string) => {
        calls.push(`${path.basename(model)}|${index ? path.basename(index) : ""}`);
        return { ok: true as const };
      },
      convert: async () => ({ ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false }),
    } as unknown as RvcHelper;
    const service = new CharacterVoiceService(made.registry, helper, () => Date.now(), () => made.tmp);
    await service.warmInspection("Narrator");
    expect(calls).toEqual(["Narrator.pth|"]);
    // The stored inspection is reused, and the warm-up is still kicked: a
    // dropped session must re-warm before this voice's next line.
    await service.warmInspection("Narrator");
    expect(calls).toEqual(["Narrator.pth|", "Narrator.pth|"]);
    made.registry.stop();

    // A failed inspection kicks nothing: there is no point warming a voice
    // the helper could not even describe.
    const broken = await freshService(tempDir(), "Broken");
    const refused: string[] = [];
    const failing = {
      bypassed: () => false,
      missedBudget() {},
      inspect: async () => ({ ok: false as const, code: "model" as const, message: "That character voice could not be read." }),
      whenWarming: async () => undefined,
      warmup: async () => {
        refused.push("warmup");
        return { ok: true as const };
      },
      convert: async () => ({ ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false }),
    } as unknown as RvcHelper;
    const failingService = new CharacterVoiceService(broken.registry, failing, () => Date.now(), () => broken.tmp);
    await failingService.warmInspection("Broken");
    expect(refused).toEqual([]);
    broken.registry.stop();
  });

  it("does not trip the circuit breaker when inspections time out", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    let opened = 0;
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        return new Scripted(opened <= 2 ? "hang" : "ok");
      },
    });
    expect(await helper.inspect(model, "", 20)).toMatchObject({ ok: false, code: "slow" });
    expect(await helper.inspect(model, "", 20)).toMatchObject({ ok: false, code: "slow" });
    expect(helper.bypassed()).toBe(false);
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    await expect(helper.convert(request(model, input, output, 0))).resolves.toMatchObject({ ok: true });
    expect(opened).toBe(3);
    helper.close();
  });

  it("fails the request and kills the helper when a reply line is too long", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    const script = path.join(dir, "flooding-helper.mjs");
    fs.writeFileSync(
      script,
      [
        'process.stdout.write(JSON.stringify({ event: "ready", proto: 1 }) + "\\n");',
        'process.stdin.on("data", () => { process.stdout.write("x".repeat(2 * 1024 * 1024) + "\\n"); });',
      ].join("\n"),
    );
    let pid = 0;
    const helper = new RvcHelper({
      command: process.execPath,
      script,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: (command, args, env) => {
        const session = openRvcProcess(command, args, env);
        pid = session?.pid ?? 0;
        return session;
      },
    });
    await expect(helper.inspect(model, "", 5_000)).resolves.toMatchObject({ ok: false, code: "protocol" });
    expect(pid).toBeGreaterThan(0);
    await expect(waitDead(pid)).resolves.toBe(true);
    helper.close();
  });

  it("rejects requests past the queue cap instead of queueing them", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    const held = new Scripted("ok");
    held.hold = true;
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => held,
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    const first = helper.convert(request(model, input, output, 0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(held.payloads).toHaveLength(1);
    const queued = Array.from({ length: 15 }, () => helper.convert(request(model, input, output, 0)));
    await expect(helper.convert(request(model, input, output, 0))).resolves.toMatchObject({ ok: false, code: "busy" });
    held.hold = false;
    held.release();
    await expect(first).resolves.toMatchObject({ ok: true });
    for (const pending of queued) {
      await expect(pending).resolves.toMatchObject({ ok: true });
    }
    helper.close();
  });

  it("drains the queue on close so queued work does not respawn the helper", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    const held = new Scripted("ok");
    held.hold = true;
    let opened = 0;
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        return opened === 1 ? held : new Scripted("ok");
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    const againOut = path.join(tmp, "stream-cleric-rvc-out-1-2-4.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    const first = helper.convert(request(model, input, output, 0));
    const second = helper.convert(request(model, input, againOut, 0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(held.payloads).toHaveLength(1);
    const closedAt = Date.now();
    helper.close();
    expect(held.closed).toBe(true);
    // The queued request settles promptly with the did-not-start outcome
    // instead of running afterwards and spawning a fresh helper. The
    // in-flight request settles the same way rather than retrying into
    // a respawn; neither sets the backoff.
    await expect(second).resolves.toMatchObject({ ok: false, code: "internal", message: "The voice engine did not start." });
    expect(Date.now() - closedAt).toBeLessThan(500);
    await expect(first).resolves.toMatchObject({ ok: false, code: "internal", message: "The voice engine did not start." });
    expect(opened).toBe(1);
    // A request made after close() behaves exactly as it did before:
    // it starts the helper again and converts.
    await expect(helper.convert(request(model, input, output, 0))).resolves.toMatchObject({ ok: true });
    expect(opened).toBe(2);
    helper.close();
  });

  it("does not respawn the helper for a warm-up queued before close", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    const held = new Scripted("ok");
    held.hold = true;
    let opened = 0;
    const helper = new RvcHelper({
      now: () => 5_000,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        return opened === 1 ? held : new Scripted("ok");
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    const first = helper.convert(request(model, input, output, 0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(held.payloads).toHaveLength(1);
    helper.warm();
    helper.close();
    await expect(first).resolves.toMatchObject({ ok: false, code: "internal" });
    // Let the queued warm-up's turn come and go.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(opened).toBe(1);
    expect(helper.running()).toBe(false);
    helper.close();
  });

  it("charges helper startup to the line budget instead of waiting for ready", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    let opened = 0;
    const helper = new RvcHelper({
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        return new DelayedReady(300);
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    const started = Date.now();
    const result = await helper.convert({ ...request(model, input, output, 0), timeoutMs: 60 });
    const elapsed = Date.now() - started;
    expect(result).toMatchObject({ ok: false, code: "slow" });
    expect(elapsed).toBeLessThan(250);
    expect(opened).toBeLessThanOrEqual(2);
    helper.close();
  });

  it("keeps a slow cold start alive past the line budget so the next line reuses it", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    let opened = 0;
    const sessions: DelayedReady[] = [];
    const helper = new RvcHelper({
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        const session = new DelayedReady(300);
        sessions.push(session);
        return session;
      },
    });
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));
    // The ready line arrives at 300 ms: after this line's 60 ms budget,
    // but well within the start budget. The line reports slow, yet the
    // starting session must not be closed for it.
    const first = await helper.convert({ ...request(model, input, output, 0), timeoutMs: 60 });
    expect(first).toMatchObject({ ok: false, code: "slow" });
    expect(opened).toBe(1);
    expect(sessions[0]?.closed).toBe(false);
    // The next line joins the same start instead of respawning, and
    // converts once the helper finishes starting.
    const second = await helper.convert({ ...request(model, input, output, 0), timeoutMs: 5_000 });
    expect(second).toMatchObject({ ok: true, device: "cpu" });
    expect(opened).toBe(1);
    expect(helper.running()).toBe(true);
    helper.close();
  });

  it("gives a retry only the remaining budget, and skips a retry when the budget is spent", async () => {
    const dir = tempDir();
    const voices = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(voices);
    fs.mkdirSync(tmp);
    const model = path.join(voices, "Name.pth");
    fs.writeFileSync(model, "voice");
    const input = path.join(tmp, "stream-cleric-rvc-in-1-2-3.wav");
    const output = path.join(tmp, "stream-cleric-rvc-out-1-2-3.wav");
    fs.writeFileSync(input, pcmWav(1600, 16000));

    // Partially spent: the first session dies 70 ms into a 160 ms budget,
    // so the retry's payload must carry only the remainder as budgetMs.
    let opened = 0;
    const sessions: Scripted[] = [];
    const helper = new RvcHelper({
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        opened += 1;
        if (opened === 1) return new DieAfter(70);
        const session = new Scripted("ok");
        sessions.push(session);
        return session;
      },
    });
    const retried = await helper.convert({ ...request(model, input, output, 0), timeoutMs: 160 });
    expect(retried).toMatchObject({ ok: true });
    const retryBudget = sessions[0]?.payloads[0]?.budgetMs ?? Number.NaN;
    expect(retryBudget).toBeGreaterThan(0);
    expect(retryBudget).toBeLessThan(130);
    helper.close();

    // Fully spent: the dying attempt consumes past the deadline (the fake
    // clock jumps), so no second session is spawned at all.
    let now = 5_000;
    let openedSpent = 0;
    const spent = new RvcHelper({
      now: () => now,
      voicesDir: () => voices,
      tmpDir: () => tmp,
      open: () => {
        openedSpent += 1;
        return openedSpent === 1
          ? new DieAfter(0, () => {
              now += 2_000;
            })
          : new Scripted("ok");
      },
    });
    const spentResult = await spent.convert({ ...request(model, input, output, 0), timeoutMs: 1_000 });
    expect(spentResult).toMatchObject({ ok: false, code: "slow" });
    expect(openedSpent).toBe(1);
    spent.close();
  });

  it("reports a burned line budget with the voice and skips a cold voice", async () => {
    const made = await freshService(tempDir(), "Narrator");
    const model = path.join(path.dirname(made.tmp), "voices", "Narrator.pth");
    let misses = 0;
    let inspects = 0;
    let converts = 0;
    // The helper's real rule: a service-level miss only counts for a voice
    // that finished warm-up. Here `warm` stands in for the helper's session set.
    let warm = false;
    const helper = {
      bypassed: () => misses >= 2,
      missedBudget(voice?: string) {
        if (voice !== model || !warm) return;
        misses += 1;
      },
      whenWarming: async () => undefined,
      warmup: async () => ({ ok: true as const }),
      inspect: async () => {
        inspects += 1;
        return { ok: false as const, code: "slow" as const, message: RVC_SLOW_NOTE };
      },
      convert: async () => {
        converts += 1;
        return { ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false };
      },
    } as unknown as RvcHelper;
    const service = new CharacterVoiceService(made.registry, helper, () => Date.now(), () => made.tmp);
    const wav = pcmWav(16000, 16000);
    // Cold: a line whose inspection burns the budget is reported with the
    // voice, and the helper ignores it, so the breaker stays shut.
    await expect(service.convert(wav, "Narrator", 0)).resolves.toMatchObject({ ok: false, code: "slow" });
    await expect(service.convert(wav, "Narrator", 0)).resolves.toMatchObject({ ok: false, code: "slow" });
    await expect(service.convert(wav, "Narrator", 0)).resolves.toMatchObject({ ok: false, code: "slow" });
    expect(inspects).toBe(3);
    expect(misses).toBe(0);
    // Warm: the same lines now count, and two of them open the pause.
    warm = true;
    await expect(service.convert(wav, "Narrator", 0)).resolves.toMatchObject({ ok: false, code: "slow" });
    expect(misses).toBe(1);
    await expect(service.convert(wav, "Narrator", 0)).resolves.toMatchObject({ ok: false, code: "slow" });
    expect(misses).toBe(2);
    // After the pause opens: the next line falls back at once, no inspection.
    await expect(service.convert(wav, "Narrator", 0)).resolves.toMatchObject({ ok: false, code: "slow", message: RVC_BREAKER_NOTE });
    expect(inspects).toBe(5);
    expect(converts).toBe(0);
    made.registry.stop();
  });

  it("cleans up the temp-wav registration when the temp write fails", async () => {
    const dir = tempDir();
    const folder = path.join(dir, "voices");
    const tmp = path.join(dir, "tmp");
    fs.mkdirSync(folder);
    fs.mkdirSync(tmp);
    const model = path.join(folder, "Narrator.pth");
    fs.writeFileSync(model, voiceZip());
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(model, old, old);
    const helper = {
      bypassed: () => false,
      missedBudget() {},
      whenWarming: async () => undefined,
      warmup: async () => ({ ok: true as const }),
      inspect: async () => ({ ok: true as const, sr: 40000, version: "v2" as const, f0: true, indexOk: true }),
      convert: async () => ({ ok: true as const, ms: 1, sr: 40000, device: "cpu", fellBack: false }),
    } as unknown as RvcHelper;
    const registry = new CharacterVoices({
      settings: () => ({ characterVoice: "", characterVoicesDir: folder }),
      cacheFile: path.join(dir, "character-voices.json"),
    });
    const service = new CharacterVoiceService(registry, helper, () => 424_242, () => tmp);
    await registry.rescan();
    // The first conversion's input path (a fixed clock makes its name
    // predictable) is a dangling symlink, so the temp-wav write fails the
    // way an ENOSPC or a vanished tmp dir would, while cleanup can still run.
    const staleName = `stream-cleric-rvc-in-${process.pid}-424242-0.wav`;
    const stale = path.join(tmp, staleName);
    fs.symlinkSync(path.join(dir, "gone", "target.wav"), stale);
    await expect(service.convert(pcmWav(16000, 16000), "Narrator", 0)).rejects.toThrow();
    // The failed write's input name must not stay in the sweep keep-set:
    // a stale file with that exact name is swept like any other leftover.
    fs.rmSync(stale, { force: true });
    fs.writeFileSync(stale, "old");
    fs.utimesSync(stale, new Date(424_242 - 120_000), new Date(424_242 - 120_000));
    await expect(service.convert(pcmWav(16000, 16000), "missing", 0)).resolves.toMatchObject({ ok: false, code: "model" });
    expect(fs.existsSync(stale)).toBe(false);
    registry.stop();
  });

  it("does not wire the helper into speech or the page", () => {
    expect(fs.readFileSync("src/main/tts/builtin.ts", "utf8")).not.toContain("rvc-helper");
    expect(fs.readFileSync("src/main/tts/speak.ts", "utf8")).not.toContain("CharacterVoiceService");
    expect(fs.readFileSync("src/main/tts/character-voices.ts", "utf8")).not.toMatch(/child_process|\bspawn\(/);
    expect(fs.existsSync(rvcHelperScript())).toBe(true);
    const builder = fs.readFileSync("electron-builder.yml", "utf8");
    expect(builder).toContain("from: helper/rvc");
    expect(builder).toContain("to: rvc");
    expect(builder).toContain("!tests/**");
    const safe = spawnSync("python3", ["helper/rvc/tests/test_safe_load.py"], { encoding: "utf8" });
    expect(safe.status, `${safe.stdout}\n${safe.stderr}`).toBe(0);
    const protocol = spawnSync("python3", ["helper/rvc/tests/test_protocol.py"], { encoding: "utf8" });
    expect(protocol.status, `${protocol.stdout}\n${protocol.stderr}`).toBe(0);
    const configs = spawnSync("python3", ["helper/rvc/tests/test_rmvpe_configs.py"], { encoding: "utf8" });
    expect(configs.status, `${configs.stdout}\n${configs.stderr}`).toBe(0);
  });
});

class Scripted implements RvcSession {
  readonly logs: string[] = [];
  readonly pid = null;
  exited = false;
  closed = false;
  hold = false;
  readonly payloads: Array<{ op?: string; model?: string; pitch?: number; indexRate?: number; index?: string; budgetMs?: number }> = [];
  private lines: string[] = [];
  private waiters: Array<(line: string | null) => void> = [];
  private held: string | null = null;

  /**
   * `hangOps` narrows a "hang" session to those ops so one session can answer
   * a warm-up and still stall a convert. `failWarmup` answers a warm-up with
   * the model failure, the way a broken checkpoint would.
   */
  constructor(
    private readonly mode: "ok" | "die" | "hang" | "dead",
    private readonly opts: { hangOps?: readonly string[]; failWarmup?: boolean } = {},
  ) {
    if (mode === "dead") {
      this.exited = true;
      return;
    }
    this.lines.push(JSON.stringify({ event: "ready", proto: 1, python: "3.12.0", torch: "0", devices: ["cpu"], device: "cpu" }));
  }

  write(line: string): void {
    const msg = JSON.parse(line) as { id?: number; op?: string; model?: string; pitch?: number; indexRate?: number; index?: string; output?: string; budgetMs?: number };
    this.payloads.push({ op: msg.op, model: msg.model, pitch: msg.pitch, indexRate: msg.indexRate, index: msg.index, budgetMs: msg.budgetMs });
    if (this.mode === "die") {
      this.exited = true;
      this.push(null);
      return;
    }
    if (this.mode === "hang" && (!this.opts.hangOps || this.opts.hangOps.includes(msg.op ?? ""))) return;
    if (msg.op === "warmup" && this.opts.failWarmup) {
      this.push(JSON.stringify({ id: msg.id, ok: false, code: "model", message: "That character voice could not be read." }));
      return;
    }
    if (msg.output) fs.writeFileSync(msg.output, pcmWav(800, 40000));
    const body =
      msg.op === "inspect"
        ? { id: msg.id, ok: true, sr: 40000, version: "v2", f0: true, indexOk: true }
        : { id: msg.id, ok: true, ms: 5, sr: 40000, device: "cpu" };
    const encoded = JSON.stringify(body);
    if (this.hold) this.held = encoded;
    else this.push(encoded);
  }

  release(): void {
    if (this.held == null) return;
    const line = this.held;
    this.held = null;
    this.push(line);
  }

  read(timeoutMs: number): Promise<string | null> {
    if (this.lines.length > 0) return Promise.resolve(this.lines.shift() ?? null);
    if (this.exited) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(finish);
        if (at >= 0) this.waiters.splice(at, 1);
        resolve(null);
      }, Math.max(1, timeoutMs));
      const finish = (line: string | null) => {
        clearTimeout(timer);
        resolve(line);
      };
      this.waiters.push(finish);
    });
  }

  close(): void {
    this.closed = true;
    this.exited = true;
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }

  private push(line: string | null): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(line);
    else if (line != null) this.lines.push(line);
  }
}

/** A session whose ready line arrives after a delay; reads honour their timeout like the real session. */
class DelayedReady implements RvcSession {
  readonly logs: string[] = [];
  readonly pid = null;
  exited = false;
  closed = false;
  private readyAt: number;
  private readySent = false;
  private lines: string[] = [];
  private waiters: Array<(line: string | null) => void> = [];

  constructor(delayMs: number) {
    this.readyAt = Date.now() + delayMs;
  }

  write(line: string): void {
    const msg = JSON.parse(line) as { id?: number; op?: string; output?: string };
    if (msg.output) fs.writeFileSync(msg.output, pcmWav(800, 40000));
    const body =
      msg.op === "inspect"
        ? { id: msg.id, ok: true, sr: 40000, version: "v2", f0: true, indexOk: true }
        : { id: msg.id, ok: true, ms: 5, sr: 40000, device: "cpu" };
    const waiter = this.waiters.shift();
    if (waiter) waiter(JSON.stringify(body));
    else this.lines.push(JSON.stringify(body));
  }

  async read(timeoutMs: number): Promise<string | null> {
    if (!this.readySent) {
      const wait = this.readyAt - Date.now();
      if (wait > timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, Math.max(1, timeoutMs)));
        return null;
      }
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      this.readySent = true;
      return JSON.stringify({ event: "ready", proto: 1 });
    }
    if (this.lines.length > 0) return this.lines.shift() ?? null;
    if (this.exited) return null;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), Math.max(1, timeoutMs));
      this.waiters.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });
  }

  close(): void {
    this.closed = true;
    this.exited = true;
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }
}

/** A session that answers ready at once, then dies on the request after a delay. */
class DieAfter implements RvcSession {
  readonly logs: string[] = [];
  readonly pid = null;
  exited = false;
  closed = false;
  private readySent = false;

  constructor(
    private readonly delayMs: number,
    private readonly onDie?: () => void,
  ) {}

  write(): void {}

  async read(): Promise<string | null> {
    if (!this.readySent) {
      this.readySent = true;
      return JSON.stringify({ event: "ready", proto: 1 });
    }
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    this.exited = true;
    this.onDie?.();
    return null;
  }

  close(): void {
    this.closed = true;
    this.exited = true;
  }
}

class ManualClock {
  private timers: { at: number; fn: () => void; cancel: boolean }[] = [];

  constructor(
    private readonly read: () => number,
    private readonly write: (value: number) => void,
  ) {}

  schedule(ms: number, fn: () => void): () => void {
    const item = { at: this.read() + ms, fn, cancel: false };
    this.timers.push(item);
    return () => {
      item.cancel = true;
    };
  }

  advance(ms: number): void {
    this.write(this.read() + ms);
    const due = this.timers.filter((item) => !item.cancel && item.at <= this.read());
    this.timers = this.timers.filter((item) => item.cancel || item.at > this.read());
    for (const item of due) item.fn();
  }
}

function request(model: string, input: string, output: string, pitch: number) {
  return { model, index: "", input, output, pitch, indexRate: 0.5, protect: 0.33, timeoutMs: 1_000 };
}

function pcmWav(frames: number, rate: number): Buffer {
  const body = Buffer.alloc(frames * 2);
  if (frames > 0) body.writeInt16LE(1000, 0);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + body.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(body.length, 40);
  return Buffer.concat([header, body]);
}

function voiceZip(): Buffer {
  const data = Buffer.concat([Buffer.from("data.pkl-body"), Buffer.alloc(1200, 7)]);
  const name = Buffer.from("data.pkl");
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const header = Buffer.alloc(30 + name.length);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(data.length, 18);
  header.writeUInt32LE(data.length, 22);
  header.writeUInt16LE(name.length, 26);
  name.copy(header, 30);
  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(header.length + data.length, 42);
  name.copy(central, 46);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(header.length + data.length, 16);
  return Buffer.concat([header, data, central, end]);
}

async function freshService(dir: string, name: string): Promise<{ registry: CharacterVoices; tmp: string }> {
  const folder = path.join(dir, "voices");
  const tmp = path.join(dir, "tmp");
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });
  const model = path.join(folder, `${name}.pth`);
  fs.writeFileSync(model, voiceZip());
  const old = new Date(Date.now() - 10_000);
  fs.utimesSync(model, old, old);
  const registry = new CharacterVoices({
    settings: () => ({ characterVoice: "", characterVoicesDir: folder }),
    cacheFile: path.join(dir, `${name}-voices.json`),
  });
  await registry.rescan();
  return { registry, tmp };
}

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-rvc-"));
  dirs.push(dir);
  return dir;
}

function waitDead(pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      try {
        process.kill(pid, 0);
        if (Date.now() - started > 2_000) resolve(false);
        else setTimeout(tick, 20);
      } catch {
        resolve(true);
      }
    };
    tick();
  });
}
