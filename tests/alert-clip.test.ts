import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readAlertClip } from "../src/main/actions/alert-clip";
import { alertClipKind, sniffImage, sniffVideo } from "../src/shared/alert-media";
import { overlayAlertMessage } from "../src/shared/event-frame";
import { tempDir } from "./helpers/bot";

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const webm = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]);

describe("alert clips", () => {
  it("accepts a sniffed image or video and refuses a mismatched or remote file", async () => {
    expect(sniffImage(png)).toBe("image/png");
    expect(sniffVideo(webm)).toBe("video/webm");
    const mp4 = new Uint8Array(16);
    mp4.set([0x66, 0x74, 0x79, 0x70], 4);
    mp4.set([0x69, 0x73, 0x6f, 0x6d], 8);
    expect(sniffVideo(mp4)).toBe("video/mp4");
    const m4a = new Uint8Array(16);
    m4a.set([0x66, 0x74, 0x79, 0x70], 4);
    m4a.set([0x4d, 0x34, 0x41, 0x20], 8);
    expect(sniffVideo(m4a)).toBeNull();
    expect(alertClipKind("https://evil.example/a.png")).toBeNull();
    expect(alertClipKind("../secret.png")).toBeNull();
    expect(alertClipKind("/tmp/clip.svg")).toBeNull();

    const dir = tempDir("cleric-clip-");
    const image = path.join(dir, "hello.png");
    const fake = path.join(dir, "notes.png");
    fs.writeFileSync(image, png);
    fs.writeFileSync(fake, "not an image");
    expect(await readAlertClip(image)).toMatchObject({ kind: "image", mime: "image/png" });
    await expect(readAlertClip(fake)).rejects.toThrow(/match its type/);
    await expect(readAlertClip(path.join(dir, "missing.png"))).rejects.toThrow(/could not be read/);
    const message = overlayAlertMessage({
      media: "image",
      clip: "/tmp/hello.png",
      volume: 2,
      durationMs: 4000,
      title: "Hi",
      user: "Ada",
      amount: "",
      text: "ada@example.com",
    });
    expect(message.clip).toBe("");
    expect(message.media).toBe("");
    expect(JSON.stringify(message)).not.toContain("hello.png");
    expect(JSON.stringify(message)).not.toContain("ada@example.com");
  });
});
