import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { localAlertMedia } from "../src/main/alert-media";
import { readCardImage } from "../src/main/tts/card";
import { TtsLibrary } from "../src/main/tts/delivery";
import { readPackageBytesAsync } from "../src/main/widget-document";
import { expectPrivateMode } from "./expect-mode";

describe("async file paths", () => {
  it("reads an alert file without changing the bytes", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-async-media-"));
    const file = path.join(dir, "clip.bin");
    const bytes = Buffer.alloc(64 * 1024, 9);
    fs.writeFileSync(file, bytes);
    expect(await localAlertMedia().read(file)).toEqual(bytes);
  });

  it("reads a speech card image and skips a file that is not an image", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-async-card-"));
    const png = path.join(dir, "card.png");
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(png, bytes);
    fs.writeFileSync(path.join(dir, "notes.txt"), "hello");
    const image = await readCardImage(png);
    expect(image?.mime).toBe("image/png");
    expect(image?.bytes.equals(bytes)).toBe(true);
    expect(await readCardImage(path.join(dir, "notes.txt"))).toBeNull();
    expect(await readCardImage(path.join(dir, "missing.png"))).toBeNull();
  });

  it("reads a package file off the main thread and still refuses a path that leaves the folder", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-async-pkg-"));
    const root = path.join(dir, "widgets", "example.goal-bar", "1.2.0");
    fs.mkdirSync(path.join(root, "assets"), { recursive: true });
    fs.writeFileSync(path.join(root, "widget.js"), "kept");
    fs.writeFileSync(path.join(dir, "secret.txt"), "secret");
    fs.symlinkSync(path.join(dir, "secret.txt"), path.join(root, "assets", "link.txt"));
    expect((await readPackageBytesAsync(dir, "example.goal-bar", "1.2.0", "widget.js"))?.toString()).toBe("kept");
    expect(await readPackageBytesAsync(dir, "example.goal-bar", "1.2.0", "../secret.txt")).toBeNull();
    expect(await readPackageBytesAsync(dir, "example.goal-bar", "1.2.0", "assets/link.txt")).toBeNull();
  });

  it("writes a downloaded voice with a temp file and rename, then removes the voice directory", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-async-voice-"));
    const model = Buffer.from("onnx-voice-bytes");
    const config = Buffer.from("{\"audio\":{}}");
    const catalog = {
      "en_US-test-medium": {
        name: "test",
        language: { code: "en_US", name_english: "English" },
        quality: "medium",
        files: {
          "en/en_US/test/medium/en_US-test-medium.onnx": { size_bytes: model.length, md5_digest: md5(model) },
          "en/en_US/test/medium/en_US-test-medium.onnx.json": { size_bytes: config.length, md5_digest: md5(config) },
        },
      },
    };
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("voices.json")) return new Response(JSON.stringify(catalog));
      if (url.endsWith(".onnx.json")) return new Response(new Uint8Array(config));
      if (url.endsWith(".onnx")) return new Response(new Uint8Array(model));
      return new Response("missing", { status: 404 });
    }) as typeof fetch;
    const library = new TtsLibrary(root, fetchImpl);
    expect(await library.loadCatalog()).toEqual({ ok: true });
    const saved = await library.downloadVoice("en_US-test-medium");
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const voiceDir = path.dirname(saved.modelPath);
    expect(fs.readdirSync(voiceDir).sort()).toEqual(["en_US-test-medium.onnx", "en_US-test-medium.onnx.json"]);
    expect(fs.readFileSync(saved.modelPath)).toEqual(model);
    expect(fs.readFileSync(`${saved.modelPath}.json`)).toEqual(config);
    expectPrivateMode(saved.modelPath, 0o600);
    expectPrivateMode(`${saved.modelPath}.json`, 0o600);
    const removed = await library.deleteVoice("en_US-test-medium");
    expect(removed.ok).toBe(true);
    expect(fs.existsSync(voiceDir)).toBe(false);
  });
});

function md5(bytes: Buffer): string {
  return createHash("md5").update(bytes).digest("hex");
}
