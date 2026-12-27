import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { RedeemEngine } from "../src/main/redeems/engine";
import type { EventSubRedemption } from "../src/main/redeems/eventsub";
import { AlertQueue } from "../src/main/redeems/queue";
import { loadRedeemFile, saveRedeemFile } from "../src/main/redeems/store";
import { OverlayServer } from "../src/main/server";
import type { AppContext } from "../src/main/stages/types";
import { RedeemsView } from "../src/renderer/components/RedeemsView";
import { DEFAULT_VIDEO_PLACEMENT } from "../src/shared/redeems";
import {
  chooseSoundFile,
  collectSoundFiles,
  firstExistingSound,
  MAX_SOUND_FILES,
  type RedeemMapping,
  type RedeemSnapshot,
  type RewardRow,
} from "../src/shared/redeems";
import type { WithoutSeq, AppEvent } from "../src/shared/types";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const placement = { ...DEFAULT_VIDEO_PLACEMENT };

describe("sound file pool", () => {
  it("keeps a single file as filePath and drops blanks, duplicates, and a video pool", async () => {
    expect(collectSoundFiles("  /a.mp3  ", undefined)).toEqual(["/a.mp3"]);
    expect(collectSoundFiles("/a.mp3", [" /a.mp3 ", "", "  ", "/a.mp3", "/b.mp3"])).toEqual(["/a.mp3", "/b.mp3"]);
    expect(collectSoundFiles("/b.mp3", ["/a.mp3", "/b.mp3"])).toEqual(["/a.mp3", "/b.mp3"]);
    expect(collectSoundFiles("/primary.mp3", ["/a.mp3", "/b.mp3"])).toEqual(["/primary.mp3", "/a.mp3", "/b.mp3"]);
    const many = Array.from({ length: MAX_SOUND_FILES + 5 }, (_, index) => `/s${index}.mp3`);
    expect(collectSoundFiles("/extra.mp3", many)).toHaveLength(MAX_SOUND_FILES);
    expect(collectSoundFiles("/extra.mp3", many)[0]).toBe("/extra.mp3");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-pool-"));
    const file = path.join(dir, "redeems.json");
    await saveRedeemFile(file, {
      soundFolder: "/sounds",
      mappings: [
        sound("one", "/one.mp3"),
        sound("fart", "/one.mp3", ["/one.mp3", "/two.mp3", "/three.mp3"]),
        { ...sound("clip", "/clip.mp4"), action: "video", filePaths: ["/clip.mp4", "/nope.mp3"] },
      ],
    });
    const loaded = loadRedeemFile(file, "/fallback");
    expect(loaded.mappings[0]).toMatchObject({ title: "one", filePath: "/one.mp3" });
    expect(loaded.mappings[0]?.filePaths).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, "utf8")).mappings[0].filePaths).toBeUndefined();
    expect(loaded.mappings[1]).toMatchObject({
      filePath: "/one.mp3",
      filePaths: ["/one.mp3", "/two.mp3", "/three.mp3"],
    });
    expect(loaded.mappings[2]).toMatchObject({ action: "video", filePath: "/clip.mp4" });
    expect(loaded.mappings[2]?.filePaths).toBeUndefined();
    expect(loadRedeemFile(file, "/other")).toEqual(loaded);
  });

  it("picks a different existing file each call and skips one that is missing", () => {
    const files = ["/one.mp3", "/two.mp3", "/three.mp3"];
    const present = new Set(files);
    const exists = (file: string) => present.has(file);
    expect(chooseSoundFile(files, exists, () => 0)).toBe("/one.mp3");
    expect(chooseSoundFile(files, exists, () => 0.5)).toBe("/two.mp3");
    expect(chooseSoundFile(files, exists, () => 0.99)).toBe("/three.mp3");
    expect(chooseSoundFile(files, exists, () => 1)).toBe("/three.mp3");
    expect(chooseSoundFile(files, exists, () => Number.NaN)).toBe("/one.mp3");
    present.delete("/one.mp3");
    expect(chooseSoundFile(files, exists, () => 0)).toBe("/two.mp3");
    expect(chooseSoundFile(files, () => false, () => 0)).toBeNull();
    expect(chooseSoundFile(files, () => {
      throw new Error("unreadable");
    }, () => 0)).toBeNull();
    present.delete("/three.mp3");
    expect(firstExistingSound(files, exists)).toBe("/two.mp3");
    expect(firstExistingSound(files, () => false)).toBeNull();
  });
});

describe("sound redeem playback", () => {
  it("picks on each Test and live redeem, and the overlay serves that file", async () => {
    const rolls = [0, 0.99, 0.5];
    let roll = 0;
    let randomCalls = 0;
    const { dir, port, engine, events, close } = await start((() => {
      randomCalls += 1;
      return rolls[roll++] ?? 0;
    }));
    try {
      const files = writeSounds(dir);
      await engine.saveMapping(sound("Fart", files[0]!, files));
      expect(randomCalls).toBe(0);
      const saved = JSON.parse(fs.readFileSync(path.join(dir, "redeems.json"), "utf8")) as {
        mappings: RedeemMapping[];
      };
      expect(saved.mappings[0]).toMatchObject({
        title: "Fart",
        action: "sound",
        filePath: files[0],
        filePaths: files,
        volume: 100,
        enabled: true,
        placement,
      });

      const played = await connect(port);
      await engine.test("fart-reward");
      await engine.test("fart-reward");
      const frame = await played.next();
      expect(JSON.parse(frame)).toEqual({
        type: "alert-play",
        job: {
          id: expect.any(String),
          rewardId: "fart-reward",
          title: "Fart",
          media: "audio",
          volume: 1,
          maxDurationMs: null,
          box: null,
        },
      });
      expect(frame).not.toContain(dir);
      expect(frame).not.toContain("filePath");
      const queue = engine.snapshot().queue;
      expect(queue.current?.filePath).toBe(files[0]);
      expect(queue.pending.map((job) => job.filePath)).toEqual([files[2]]);
      const firstId = queue.current?.id ?? "";
      const secondId = queue.pending[0]?.id ?? "";
      expect(await text(port, `/overlay/media/fart-reward?job=${encodeURIComponent(firstId)}`)).toBe("one");
      expect(await text(port, `/overlay/media/fart-reward?job=${encodeURIComponent(secondId)}`)).toBe("three");
      expect(await text(port, "/overlay/media/fart-reward")).toBe("one");
      const ranged = await fetch(`http://127.0.0.1:${port}/overlay/media/fart-reward?job=${encodeURIComponent(secondId)}`, {
        headers: { Range: "bytes=0-2" },
      });
      expect(ranged.status).toBe(206);
      expect(ranged.headers.get("content-type")).toBe("audio/mpeg");
      expect(await ranged.text()).toBe("thr");
      expect(JSON.parse(fs.readFileSync(path.join(dir, "redeems.json"), "utf8")).mappings[0].filePath).toBe(files[0]);

      engine.clearQueue();
      play(engine, "live-1", "fart-reward", "Fart");
      expect(engine.snapshot().queue.current?.filePath).toBe(files[1]);
      expect(events.some((event) => event.type === "toast")).toBe(false);
      played.socket.close();
    } finally {
      await close();
    }
  });

  it("falls back when the chosen file is missing and still plays one saved file", async () => {
    const { dir, port, engine, events, close } = await start(() => 0.99);
    try {
      const files = writeSounds(dir);
      fs.unlinkSync(files[0]!);
      await engine.saveMapping(sound("Fart", files[0]!, files));
      await engine.test("fart-reward");
      const chosen = engine.snapshot().queue.current;
      expect(chosen?.filePath).toBe(files[2]);
      expect(await text(port, `/overlay/media/fart-reward?job=${encodeURIComponent(chosen?.id ?? "")}`)).toBe("three");
      fs.unlinkSync(files[2]!);
      expect(await text(port, `/overlay/media/fart-reward?job=${encodeURIComponent(chosen?.id ?? "")}`)).toBe("two");
      expect(await text(port, "/overlay/media/fart-reward")).toBe("two");

      engine.clearQueue();
      fs.unlinkSync(files[1]!);
      await expect(engine.test("fart-reward")).rejects.toThrow("That file is not on disk.");
      play(engine, "live-missing", "fart-reward", "Fart");
      expect(engine.snapshot().queue.current).toBeNull();
      expect(events.some((event) => event.type === "toast" && event.text === "Fart has no playable file yet.")).toBe(true);

      await engine.saveMapping(sound("Empty", ""));
      await expect(engine.test("empty-reward")).rejects.toThrow("Choose a file first. Sounds can stay empty until you add them.");
    } finally {
      await close();
    }
  });

  it("plays a single saved file the same way, including a video that was given a pool", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-one-sound-"));
    const water = path.join(dir, "water.mp3");
    const clip = path.join(dir, "clip.mp4");
    fs.writeFileSync(water, "water");
    fs.writeFileSync(clip, "clip");
    fs.writeFileSync(
      path.join(dir, "redeems.json"),
      JSON.stringify({
        soundFolder: "/sounds",
        mappings: [
          { rewardId: "water", title: "Hydrate", action: "sound", filePath: water, volume: 80, enabled: true },
          { rewardId: "clip", title: "Clip", action: "video", filePath: clip, filePaths: [clip, water], volume: 100, enabled: true },
        ],
      }),
    );
    const { port, engine, close } = await start(() => 0.99, dir);
    try {
      expect(engine.snapshot().rewards.find((row) => row.id === "water")?.mapping.filePaths).toBeUndefined();
      expect(engine.snapshot().rewards.find((row) => row.id === "clip")?.mapping.filePaths).toBeUndefined();
      const stored = engine.snapshot().rewards.find((row) => row.id === "water");
      await engine.saveMapping(stored!.mapping);
      const saved = JSON.parse(fs.readFileSync(path.join(dir, "redeems.json"), "utf8")) as { mappings: RedeemMapping[] };
      expect(saved.mappings.every((item) => item.filePaths === undefined)).toBe(true);
      await engine.test("water");
      const soundJob = engine.snapshot().queue.current;
      expect(soundJob?.filePath).toBe(water);
      expect(await text(port, `/overlay/media/water?job=${encodeURIComponent(soundJob?.id ?? "")}`)).toBe("water");
      expect(await text(port, "/overlay/media/water")).toBe("water");
      engine.clearQueue();
      await engine.test("clip");
      const clipJob = engine.snapshot().queue.current?.id ?? "";
      expect(engine.snapshot().queue.current?.filePath).toBe(clip);
      expect(await text(port, "/overlay/media/clip")).toBe("clip");
      expect(await text(port, `/overlay/media/clip?job=${encodeURIComponent(clipJob)}`)).toBe("clip");
      expect(await text(port, `/overlay/media/water?job=${encodeURIComponent(clipJob)}`)).toBe("water");
    } finally {
      await close();
    }
  });

  it("Test of one file does not keep a pool that was removed in the editor", async () => {
    const { dir, engine, close } = await start(() => 0);
    try {
      const files = writeSounds(dir);
      const saved = await engine.saveMapping(sound("Fart", files[0]!, files));
      const current = saved.rewards.find((row) => row.id === "fart-reward")?.mapping;
      expect(current?.filePaths).toEqual(files);
      await engine.test("fart-reward", { ...current!, filePath: files[1]!, filePaths: [] });
      expect(engine.snapshot().queue.current?.filePath).toBe(files[1]);
    } finally {
      await close();
    }
  });
});

describe("redeem sound editor", () => {
  it("shows one sound row, and add or remove when there are several", () => {
    const one = render(reward("Hydrate", sound("Hydrate", "/water.mp3")));
    expect(one).toContain('data-testid="sound-files"');
    expect(one).toContain('aria-label="Sound 1"');
    expect(one).toContain('data-testid="add-sound"');
    expect(one).toContain("Each redeem plays one of these at random.");
    expect(one).not.toContain("Remove sound");
    expect(one).toContain("25 pts · sound");

    const fart = sound("Fart", "/one.mp3", ["/one.mp3", "/two.mp3", "/three.mp3"]);
    const many = render(reward("Fart", fart));
    expect(many).toContain('aria-label="Sound 1"');
    expect(many).toContain('aria-label="Sound 3"');
    expect(many).toContain('aria-label="Remove sound 2"');
    expect(many).toContain("25 pts · 3 sounds");
    expect(many).toContain("/three.mp3");

    const video = render(reward("Clip", { ...sound("Clip", "/clip.mp4"), action: "video" }));
    expect(video).not.toContain('data-testid="sound-files"');
    expect(video).not.toContain("Add sound");
    expect(video).toContain("Choose a file");
    expect(video).toContain("25 pts · video");
  });
});

describe("alert queue lookup", () => {
  it("finds the current or waiting job by id", () => {
    const queue = new AlertQueue();
    const job = {
      id: "a",
      rewardId: "reward",
      title: "A",
      action: "sound" as const,
      filePath: "/a.mp3",
      volume: 100,
      maxDurationMs: null,
      owned: false,
      userName: "ace",
    };
    queue.enqueue(job);
    queue.enqueue({ ...job, id: "b", filePath: "/b.mp3" });
    expect(queue.find("a")?.filePath).toBe("/a.mp3");
    expect(queue.find("b")?.filePath).toBe("/b.mp3");
    expect(queue.find("missing")).toBeNull();
  });
});

function sound(title: string, filePath: string, filePaths?: string[]): RedeemMapping {
  const rewardId = title === "Fart" ? "fart-reward" : title === "Empty" ? "empty-reward" : title.toLowerCase();
  return {
    rewardId,
    title,
    action: "sound",
    filePath,
    ...(filePaths && filePaths.length > 1 ? { filePaths } : {}),
    volume: 100,
    maxDurationMs: null,
    enabled: true,
    placement,
  };
}

function writeSounds(dir: string): [string, string, string] {
  const files = [path.join(dir, "one.mp3"), path.join(dir, "two.mp3"), path.join(dir, "three.mp3")] as [string, string, string];
  fs.writeFileSync(files[0], "one");
  fs.writeFileSync(files[1], "two");
  fs.writeFileSync(files[2], "three");
  return files;
}

function play(engine: RedeemEngine, redemptionId: string, rewardId: string, title: string): void {
  const player = engine as unknown as { onRedemption(redemption: EventSubRedemption): void };
  player.onRedemption({
    redemptionId,
    rewardId,
    rewardTitle: title,
    rewardCost: 10,
    userName: "Ace",
    userLogin: "ace",
    userId: "77",
    userInput: "",
  });
}

async function start(random: () => number, dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sound-play-"))) {
  const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
  const port = await server.start(0);
  const events: WithoutSeq<AppEvent>[] = [];
  const ctx = {
    host: new DeskHost(),
    version: "0.18.0",
    log: new Logger(null),
    settings: {
      file: path.join(dir, "settings.json"),
      load: () => ({
        platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false },
        twitchChannel: "examplechannel",
      }),
    },
    auth: {
      state: () => ({ loggedIn: false, userId: "", login: "", scopes: [], missingScopes: [] }),
      addListener: () => () => {},
    },
    helix: {},
    server,
    emit: (event: WithoutSeq<AppEvent>) => {
      events.push(event);
    },
  } as unknown as AppContext;
  const engine = new RedeemEngine(ctx, random);
  await engine.start();
  return {
    dir,
    port,
    engine,
    events,
    close: async () => {
      await engine.stop();
      await server.stop();
    },
  };
}

async function connect(port: number): Promise<{ socket: WebSocket; next: () => Promise<string> }> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
  const messages: string[] = [];
  let waiting: ((value: string) => void) | null = null;
  let hello: (() => void) | null = null;
  const playable = (value: string) => !value.includes('"type":"hello"') && !value.includes('"type":"alert-stop"') && !value.includes('"type":"overlay-audio"');
  socket.addEventListener("message", (event) => {
    const body = String(event.data);
    if (!playable(body)) {
      if (body.includes('"type":"hello"') && hello) hello();
      return;
    }
    if (waiting) {
      const resolve = waiting;
      waiting = null;
      resolve(body);
      return;
    }
    messages.push(body);
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("overlay did not connect")), 2_000);
    hello = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("websocket failed"));
    });
  });
  return {
    socket,
    next: () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("overlay did not play")), 2_000);
        const message = messages.shift();
        if (message) {
          clearTimeout(timer);
          resolve(message);
          return;
        }
        waiting = (value) => {
          clearTimeout(timer);
          resolve(value);
        };
      }),
  };
}

async function text(port: number, pathname: string): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`);
  expect(response.status).toBe(200);
  return response.text();
}

function reward(title: string, mapping: RedeemMapping): RewardRow {
  return {
    id: mapping.rewardId,
    title,
    cost: 25,
    enabledOnTwitch: true,
    manageable: false,
    prompt: "",
    cooldownSec: 0,
    mapping,
  };
}

function render(row: RewardRow): string {
  const state: RedeemSnapshot = {
    status: "Listening for redemptions",
    scopeMissing: false,
    canManage: false,
    overlayUrl: "http://127.0.0.1:4777/overlay/alerts",
    overlayCount: 1,
    overlayVersion: "0.18.0",
    overlayHash: "abc123",
    staleOverlay: false,
    soundFolder: "/sounds",
    rewards: [row],
    hidden: [],
    queue: { current: null, pending: [] },
    alertVolume: 1,
  };
  return renderToStaticMarkup(createElement(RedeemsView, { state, onLogin: () => {} }));
}
