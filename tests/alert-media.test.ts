import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { readAlertClip } from "../src/main/actions/alert-clip";
import { localAlertMedia, type AlertMedia } from "../src/main/alert-media";
import { readChatSoundFile } from "../src/main/chat-sound-file";
import { DeskHost } from "../src/main/desk-host";

const savedWav = "/home/tester/Streaming/Sounds/water.wav";
const savedPng = "/home/tester/clip.png";

function wavBytes(): Buffer {
  return Buffer.from("RIFF....WAVE");
}

function pngBytes(): Buffer {
  const bytes = Buffer.alloc(12);
  bytes[0] = 0x89;
  bytes.write("PNG", 1);
  return bytes;
}

function memoryMedia(files: Record<string, Buffer>): AlertMedia & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    exists(filePath) {
      asked.push(filePath);
      return Object.hasOwn(files, filePath);
    },
    stat(filePath) {
      asked.push(filePath);
      const bytes = files[filePath];
      return bytes ? { size: bytes.length, isFile: true } : null;
    },
    stream(filePath) {
      asked.push(filePath);
      return Readable.from(files[filePath] ?? Buffer.alloc(0));
    },
    async read(filePath) {
      asked.push(filePath);
      const bytes = files[filePath];
      if (!bytes) throw new Error("missing");
      return bytes;
    },
  };
}

describe("alert media resolver", () => {
  it("reads a local file and does not invent a path", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-media-"));
    const file = path.join(dir, "tone.wav");
    fs.writeFileSync(file, wavBytes());
    const media = localAlertMedia();
    expect(media.exists(file)).toBe(true);
    expect(media.stat(file)).toEqual({ size: wavBytes().length, isFile: true });
    expect(await media.read(file)).toEqual(wavBytes());
    expect(media.exists(`${file}.missing`)).toBe(false);
    expect(media.stat(`${file}.missing`)).toBeNull();
    const sound = await readChatSoundFile(file, media);
    expect(sound.mime).toBe("audio/wav");
    expect(sound.bytes).toEqual(wavBytes());
  });

  it("passes the saved path to the resolver unchanged", async () => {
    const media = memoryMedia({ [savedWav]: wavBytes(), [savedPng]: pngBytes() });
    const host = new DeskHost(media);
    expect((await readChatSoundFile(savedWav, host.media)).mime).toBe("audio/wav");
    expect(await readAlertClip(savedPng, host.media)).toMatchObject({ kind: "image", mime: "image/png" });
    expect(media.asked).toContain(savedWav);
    expect(media.asked).toContain(savedPng);
    expect(media.asked.every((item) => item === savedWav || item === savedPng)).toBe(true);
  });
});
