import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../src/main/settings";
import { readChatSoundFile } from "../src/main/chat-sound-file";
import { outputDeviceList, resolveOutputDeviceId } from "../src/shared/audio-output";
import {
  CHAT_ALERT_BACKFILL_MS,
  buildChimeWav,
  defaultChatAlert,
  isSafeSoundPath,
  mergeChatAlert,
  shouldPlayChatAlert,
  sniffAudio,
  type AlertIdentity,
  type AlertMessage,
  type ChatAlertSettings,
} from "../src/shared/chat-alert";

const now = 1_700_000_000_000;
const viewer: AlertMessage = {
  platform: "twitch",
  username: "threetimestold",
  displayName: "threetimestold",
  authorId: "42",
  kind: "chat",
  timestamp: now,
};

const identity: AlertIdentity = {
  selfNames: ["Jay"],
  selfIds: ["7"],
  botNames: ["clericbot"],
  botIds: ["99"],
};

function decide(
  message: AlertMessage,
  patch: Partial<ChatAlertSettings> = {},
  extra: { lastPlayedAt?: number | null; duplicate?: boolean; identity?: AlertIdentity } = {},
) {
  return shouldPlayChatAlert({
    settings: { ...defaultChatAlert(), enabled: true, ...patch },
    message,
    identity: extra.identity ?? identity,
    now,
    lastPlayedAt: extra.lastPlayedAt ?? null,
    duplicate: extra.duplicate ?? false,
  });
}

describe("chat alert", () => {
  it("stays off until enabled, then plays a viewer message from any platform", () => {
    expect(defaultChatAlert().enabled).toBe(false);
    expect(defaultChatAlert().notices).toBe(false);
    expect(decide(viewer, { enabled: false }).reason).toBe("disabled");
    expect(decide(viewer).play).toBe(true);
    expect(decide({ ...viewer, platform: "youtube" }).play).toBe(true);
    expect(decide({ ...viewer, platform: "kick", username: "viewer", authorId: "k1" }).play).toBe(true);
  });

  it("skips the streamer, the bot, duplicates, history, and notices unless asked", () => {
    expect(decide({ ...viewer, username: "Jay", authorId: "7" }).reason).toBe("own");
    expect(decide({ ...viewer, username: "someone", authorId: "7" }).reason).toBe("own");
    expect(decide({ ...viewer, username: "clericbot", authorId: "99" }).reason).toBe("bot");
    expect(decide(viewer, {}, { duplicate: true }).reason).toBe("duplicate");
    expect(decide({ ...viewer, timestamp: now - CHAT_ALERT_BACKFILL_MS - 1 }).reason).toBe("backfill");
    const resub = { ...viewer, kind: "system", noticeKind: "resub" };
    expect(decide(resub).reason).toBe("notice");
    expect(decide(resub, { notices: true }).play).toBe(true);
  });

  it("waits out the cooldown, then plays again", () => {
    expect(decide(viewer, { cooldownMs: 2_000 }, { lastPlayedAt: now - 500 }).reason).toBe("cooldown");
    expect(decide(viewer, { cooldownMs: 2_000 }, { lastPlayedAt: now - 2_000 }).play).toBe(true);
  });

  it("persists an enabled chime and drops a remote sound path", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-alert-"));
    const store = new SettingsStore(dir);
    expect(store.load().chatAlert.enabled).toBe(false);
    await store.update({ chatAlert: { ...defaultChatAlert(), enabled: true, volume: 0.4, notices: true, soundPath: "/tmp/chime.wav" } });
    await store.update({ twitchChannel: "examplechannel" });
    const loaded = new SettingsStore(dir).load();
    expect(loaded.chatAlert.enabled).toBe(true);
    expect(loaded.chatAlert.volume).toBe(0.4);
    expect(loaded.chatAlert.notices).toBe(true);
    expect(loaded.twitchChannel).toBe("examplechannel");
    expect(mergeChatAlert(loaded.chatAlert, { soundPath: "https://evil.example/beep.wav" }).soundPath).toBe("");
    expect(loaded.chatAlert.outputDeviceId).toBe("");
    expect(isSafeSoundPath("https://cdn.example/beep.wav")).toBe(false);
    expect(isSafeSoundPath("/home/jay/beep.wav")).toBe(true);
    expect(isSafeSoundPath("C:\\sounds\\beep.wav")).toBe(true);
  });

  it("persists the output device and falls back when that device is gone", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sink-"));
    const store = new SettingsStore(dir);
    await store.update({ chatAlert: { ...defaultChatAlert(), enabled: true, outputDeviceId: "headphones" } });
    await store.update({ twitchChannel: "examplechannel" });
    const loaded = new SettingsStore(dir).load();
    expect(loaded.chatAlert.outputDeviceId).toBe("headphones");
    expect(loaded.chatAlert.enabled).toBe(true);
    expect(loaded.twitchChannel).toBe("examplechannel");
    expect(mergeChatAlert(loaded.chatAlert, { volume: 0.2 }).outputDeviceId).toBe("headphones");
    expect(mergeChatAlert(loaded.chatAlert, { outputDeviceId: "bad\u0000id" }).outputDeviceId).toBe("");
    expect(mergeChatAlert(loaded.chatAlert, { outputDeviceId: "x".repeat(300) }).outputDeviceId).toBe("");
    expect(defaultChatAlert().outputDeviceId).toBe("");

    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sink-old-"));
    fs.writeFileSync(
      path.join(legacyDir, "settings.json"),
      JSON.stringify({ chatAlert: { enabled: true, volume: 0.5, cooldownMs: 1000, notices: false, soundPath: "" } }),
    );
    expect(new SettingsStore(legacyDir).load().chatAlert.outputDeviceId).toBe("");

    const present = outputDeviceList([
      { kind: "audiooutput", deviceId: "default", label: "Default - Speakers" },
      { kind: "audiooutput", deviceId: "headphones", label: "Headphones" },
      { kind: "audioinput", deviceId: "mic", label: "Microphone" },
    ]);
    expect(resolveOutputDeviceId("headphones", present)).toBe("headphones");
    expect(resolveOutputDeviceId("unplugged", present)).toBe("");
    expect(resolveOutputDeviceId("headphones", outputDeviceList([]))).toBe("");
    expect(resolveOutputDeviceId("headphones", outputDeviceList(null))).toBe("headphones");
  });

  it("builds a wav chime and rejects a file that is not audio", async () => {
    const wav = buildChimeWav();
    expect(sniffAudio(wav)).toBe("audio/wav");
    expect(ascii(wav, 0, 4)).toBe("RIFF");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-wav-"));
    const file = path.join(dir, "chime.wav");
    fs.writeFileSync(file, wav);
    expect((await readChatSoundFile(file)).mime).toBe("audio/wav");
    const text = path.join(dir, "notes.wav");
    fs.writeFileSync(text, "not really a wave file!!!!");
    await expect(readChatSoundFile(text)).rejects.toThrow(/audio/);
    await expect(readChatSoundFile("https://example.com/beep.wav")).rejects.toThrow(/local audio/);
  });

  it("accepts an MP3 that starts with an ID3v2 tag", async () => {
    // ffmpeg loudnorm writes this shape: "ID3" plus a version byte, not the four characters "ID3".
    const tagged = Uint8Array.from([
      0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x01, 0x54, 0x58, 0x58, 0x58,
    ]);
    expect(ascii(tagged, 0, 4)).toBe("ID3\u0004");
    expect(sniffAudio(tagged)).toBe("audio/mpeg");
    const v23 = Uint8Array.from(tagged);
    v23[3] = 0x03;
    expect(sniffAudio(v23)).toBe("audio/mpeg");

    const frame = new Uint8Array(12);
    frame[0] = 0xff;
    frame[1] = 0xfb;
    expect(sniffAudio(frame)).toBe("audio/mpeg");
    expect(sniffAudio(magic("OggS"))).toBe("audio/ogg");
    expect(sniffAudio(magic("fLaC"))).toBe("audio/flac");
    const mp4 = new Uint8Array(12);
    mp4.set([0x66, 0x74, 0x79, 0x70], 4);
    expect(sniffAudio(mp4)).toBe("audio/mp4");
    const adts = new Uint8Array(12);
    adts[0] = 0xff;
    adts[1] = 0xf1;
    expect(sniffAudio(adts)).toBe("audio/mpeg");

    expect(sniffAudio(new Uint8Array(11))).toBeNull();
    expect(sniffAudio(new TextEncoder().encode("ID3 not audio!"))).toBeNull();
    const badSize = Uint8Array.from(tagged);
    badSize[6] = 0x80;
    expect(sniffAudio(badSize)).toBeNull();

    const dir = path.dirname(fileURLToPath(import.meta.url));
    const id3File = path.join(dir, "fixtures", "audio", "id3v2.mp3");
    const plainFile = path.join(dir, "fixtures", "audio", "mpeg-frame.mp3");
    expect((await readChatSoundFile(id3File)).mime).toBe("audio/mpeg");
    expect((await readChatSoundFile(plainFile)).mime).toBe("audio/mpeg");
    const notes = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cleric-mp3-")), "notes.mp3");
    fs.writeFileSync(notes, "not really an mp3 file!!!");
    await expect(readChatSoundFile(notes)).rejects.toThrow(/audio/);
    await expect(readChatSoundFile("/tmp/../secret.mp3")).rejects.toThrow(/local audio/);
    await expect(readChatSoundFile("https://example.com/beep.mp3")).rejects.toThrow(/local audio/);
  });
});

function magic(text: string): Uint8Array {
  const bytes = new Uint8Array(12);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.slice(start, end));
}
