import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { flushDurableWrites } from "../src/shared/durable-write";
import { registerCharacterVoiceIpc } from "../src/main/ipc/character-voice";
import type { WindowIpc } from "../src/main/ipc/types";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/main/logger";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { CharacterImportConflict, CharacterVoices } from "../src/main/tts/character-voices";
import { setSpeechProcessRunner } from "../src/main/tts/speak";
import { loadTtsSettings, saveTtsSettings, ttsSettingsPath } from "../src/main/tts/settings-file";
import { TtsView } from "../src/renderer/components/TtsView";
import {
  characterEngineReady,
  CHARACTER_PTH_MAX_BYTES,
  CHARACTER_RIGHTS_NOTE,
  CHARACTER_SETUP_HINT,
  CHARACTER_ZIP_MAX_ENTRIES,
  launchWarmDecision,
  normalizeCharacterDevice,
  normalizeCharacterIndexRate,
  normalizeCharacterPitch,
  normalizeCharacterVoiceId,
  pairVoiceFiles,
} from "../src/shared/character-voice";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import { newAskProfile } from "../src/shared/ask-ai";
import type { TtsPanel } from "../src/shared/tts";

const dirs: string[] = [];
const engines: ChatOverlayEngine[] = [];

afterEach(async () => {
  setSpeechProcessRunner(null);
  for (const engine of engines) await engine.stop();
  engines.length = 0;
  await flushDurableWrites().catch(() => undefined);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("character voice ids and settings", () => {
  it("keeps an older tts.json and clamps the new fields", async () => {
    const dir = tempDir();
    const file = ttsSettingsPath(dir);
    fs.writeFileSync(file, JSON.stringify({ piperBin: "/opt/piper/piper", modelPath: "/voices/plain.onnx", volume: 40 }));
    const loaded = loadTtsSettings(file);
    expect(loaded.piperBin).toBe("/opt/piper/piper");
    expect(loaded.modelPath).toBe("/voices/plain.onnx");
    expect(loaded.volume).toBe(40);
    expect(loaded.characterVoice).toBe("");
    expect(loaded.characterPitch).toBe(0);
    expect(loaded.characterIndexRate).toBe(0.5);
    expect(loaded.characterDevice).toBe("auto");
    expect(loaded.characterVoicesDir).toBe("");
    const saved = await saveTtsSettings(file, {
      ...loaded,
      characterVoice: "Folder/Name",
      characterPitch: 40,
      characterIndexRate: 2,
      characterDevice: "rocm",
      characterVoicesDir: "/voices",
    });
    expect(saved.characterVoice).toBe("Folder/Name");
    expect(saved.characterPitch).toBe(12);
    expect(saved.characterIndexRate).toBe(1);
    expect(saved.characterDevice).toBe("rocm");
    expect(loadTtsSettings(file).piperBin).toBe("/opt/piper/piper");
    expect(normalizeCharacterVoiceId("../Name")).toBe("");
    expect(normalizeCharacterVoiceId("A/B/C")).toBe("");
    expect(normalizeCharacterVoiceId("Folder/Name")).toBe("Folder/Name");
    expect(normalizeCharacterPitch(-40)).toBe(-12);
    expect(normalizeCharacterIndexRate("nope")).toBe(0.5);
    expect(normalizeCharacterDevice("directml")).toBe("auto");
    expect(normalizeCharacterDevice("rocm")).toBe("rocm");
  });

  it("loads a saved directml device preference as auto", async () => {
    const dir = tempDir();
    const file = ttsSettingsPath(dir);
    fs.writeFileSync(file, JSON.stringify({ characterDevice: "directml" }));
    expect(loadTtsSettings(file).characterDevice).toBe("auto");
    const saved = await saveTtsSettings(file, { ...loadTtsSettings(file), characterDevice: "directml" as never });
    expect(saved.characterDevice).toBe("auto");
    expect(loadTtsSettings(file).characterDevice).toBe("auto");
  });

  it("pairs a subfolder index only when it is unambiguous", () => {
    const pth = [{ name: "model.pth", stem: "model" }];
    expect(pairVoiceFiles(pth, [{ name: "added.index", stem: "added" }], false)).toEqual([{ pth: "model.pth", index: "added.index" }]);
    expect(pairVoiceFiles(pth, [{ name: "added.index", stem: "added" }], true)).toEqual([{ pth: "model.pth", index: "" }]);
    expect(pairVoiceFiles(pth, [{ name: "a.index", stem: "a" }, { name: "b.index", stem: "b" }], false)).toEqual([{ pth: "model.pth", index: "" }]);
    expect(pairVoiceFiles(
      [{ name: "one.pth", stem: "one" }, { name: "two.pth", stem: "two" }],
      [{ name: "extra.index", stem: "extra" }],
      false,
    )).toEqual([{ pth: "one.pth", index: "" }, { pth: "two.pth", index: "" }]);
  });
});

describe("character voice folder", () => {
  it("lists a root pair, a subfolder, and a zip, and ignores partial files", async () => {
    const voices = makeVoices();
    const root = voices.folder;
    writeModel(path.join(root, "alpha.pth"));
    fs.writeFileSync(path.join(root, "alpha.index"), Buffer.alloc(32, 2));
    fs.mkdirSync(path.join(root, "beta"));
    writeModel(path.join(root, "beta", "model.pth"));
    fs.writeFileSync(path.join(root, "beta", "added.index"), Buffer.alloc(24, 3));
    fs.writeFileSync(path.join(root, "gamma.zip"), storedZip([{ name: "model.pth", data: modelBytes() }]));
    writeModel(path.join(root, "alpha.pth.crdownload"));
    fs.writeFileSync(path.join(root, "waiting.part"), modelBytes());
    age(path.join(root, "alpha.pth"));
    age(path.join(root, "alpha.index"));
    age(path.join(root, "beta", "model.pth"));
    age(path.join(root, "beta", "added.index"));
    age(path.join(root, "gamma.zip"));
    age(path.join(root, "alpha.pth.crdownload"));
    age(path.join(root, "waiting.part"));
    const listed = await voices.registry.rescan();
    expect(listed.voices.map((voice) => voice.id)).toEqual(["alpha", "beta/model", "gamma/model"]);
    expect(listed.voices.every((voice) => voice.status === "needs-setup")).toBe(true);
    const cache = JSON.parse(fs.readFileSync(voices.cache, "utf8")) as { voices: Record<string, { indexBytes: number }> };
    expect(cache.voices.alpha?.indexBytes).toBe(32);
    expect(cache.voices["beta/model"]?.indexBytes).toBe(24);
    const extracted = path.join(root, "gamma", "model.pth");
    const stamped = fs.statSync(extracted).mtimeMs;
    await voices.registry.rescan();
    expect(fs.statSync(extracted).mtimeMs).toBe(stamped);
    expect(listed.voices.map((voice) => voice.label).join(" ")).not.toMatch(/disney|mario|pokemon/i);
  });

  it("waits until a new file stops growing, then lists it", async () => {
    const clock = new FakeClock();
    const voices = makeVoices(clock, new FakeWatch());
    writeModel(path.join(voices.folder, "alpha.pth"));
    voices.registry.start();
    expect(voices.registry.view().voices).toEqual([]);
    clock.advance(1_999);
    expect(voices.registry.view().voices).toEqual([]);
    fs.appendFileSync(path.join(voices.folder, "alpha.pth"), Buffer.alloc(20, 4));
    clock.advance(2_000);
    expect(voices.registry.view().voices).toEqual([]);
    clock.advance(2_000);
    expect(voices.registry.view().voices.map((voice) => voice.id)).toEqual(["alpha"]);
    voices.registry.stop();
  });

  it("shows a stable file on the debounced watch", async () => {
    const clock = new FakeClock();
    const watch = new FakeWatch();
    const voices = makeVoices(clock, watch);
    voices.registry.start();
    expect(voices.registry.view().voices).toEqual([]);
    writeModel(path.join(voices.folder, "alpha.pth"));
    age(path.join(voices.folder, "alpha.pth"), clock.now - 10_000);
    watch.fire(voices.folder);
    clock.advance(499);
    expect(voices.registry.view().voices).toEqual([]);
    clock.advance(1);
    expect(voices.registry.view().voices.map((voice) => voice.id)).toEqual(["alpha"]);
    voices.registry.stop();
  });

  it("refuses a zip that escapes the folder, is too large, or has too many files", async () => {
    const voices = makeVoices();
    const outside = path.join(voices.dir, "outside.txt");
    fs.writeFileSync(path.join(voices.folder, "escape.zip"), storedZip([{ name: "../outside.txt", data: Buffer.from("nope") }]));
    fs.writeFileSync(path.join(voices.folder, "huge.zip"), storedZip([{ name: "model.pth", data: Buffer.from("tiny"), uncompressed: CHARACTER_PTH_MAX_BYTES + 1 }]));
    const many = Array.from({ length: CHARACTER_ZIP_MAX_ENTRIES + 1 }, (_, index) => ({ name: `note-${index}.txt`, data: Buffer.from("x") }));
    fs.writeFileSync(path.join(voices.folder, "many.zip"), storedZip(many));
    age(path.join(voices.folder, "escape.zip"));
    age(path.join(voices.folder, "huge.zip"));
    age(path.join(voices.folder, "many.zip"));
    const listed = await voices.registry.rescan();
    expect(listed.voices).toEqual([]);
    expect(fs.existsSync(outside)).toBe(false);
    expect(fs.existsSync(path.join(voices.folder, "escape"))).toBe(false);
    expect(fs.existsSync(path.join(voices.folder, "huge"))).toBe(false);
    expect(fs.existsSync(path.join(voices.folder, "many"))).toBe(false);
    expect([
      "That archive contains a path that leaves the folder.",
      "That archive is too large.",
      "That archive has too many files.",
    ]).toContain(listed.lastNote);
  });

  it("replaces only the files it unpacked when a zip changes", async () => {
    const clock = new FakeClock();
    const voices = makeVoices(clock, new FakeWatch());
    const root = voices.folder;
    const pthV1 = storedZip([{ name: "archive/data.pkl", data: Buffer.alloc(1100, 3) }]);
    const pthV2 = storedZip([{ name: "archive/data.pkl", data: Buffer.alloc(1100, 4) }]);
    const zipPath = path.join(root, "gamma.zip");
    fs.writeFileSync(
      zipPath,
      storedZip([
        { name: "model.pth", data: pthV1 },
        { name: "extra.txt", data: Buffer.from("first note") },
      ]),
    );
    age(zipPath, clock.now - 10_000);
    voices.registry.start();
    const dest = path.join(root, "gamma");
    expect(fs.readFileSync(path.join(dest, "model.pth")).equals(pthV1)).toBe(true);
    expect(fs.existsSync(path.join(dest, "extra.txt"))).toBe(true);
    const marker = JSON.parse(fs.readFileSync(path.join(dest, ".stream-cleric-unpacked.json"), "utf8")) as { files?: string[] };
    expect(marker.files).toEqual(["model.pth", "extra.txt"]);
    fs.writeFileSync(path.join(dest, "keep.txt"), "mine");
    fs.writeFileSync(zipPath, storedZip([{ name: "model.pth", data: pthV2 }]));
    age(zipPath, clock.now - 5_000);
    await voices.registry.rescan();
    clock.advance(2_000);
    expect(fs.readFileSync(path.join(dest, "model.pth")).equals(pthV2)).toBe(true);
    expect(fs.existsSync(path.join(dest, "extra.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(dest, "keep.txt"), "utf8")).toBe("mine");
    const next = JSON.parse(fs.readFileSync(path.join(dest, ".stream-cleric-unpacked.json"), "utf8")) as { files?: string[] };
    expect(next.files).toEqual(["model.pth"]);
    expect(voices.registry.view().voices.map((voice) => voice.id)).toContain("gamma/model");
    voices.registry.stop();
  });

  it("keeps the previous working voice when a re-unpack fails midway", async () => {
    const clock = new FakeClock();
    const voices = makeVoices(clock, new FakeWatch());
    const root = voices.folder;
    const pthV1 = storedZip([{ name: "archive/data.pkl", data: Buffer.alloc(1100, 3) }]);
    const pthV2 = storedZip([{ name: "archive/data.pkl", data: Buffer.alloc(1100, 4) }]);
    const zipPath = path.join(root, "gamma.zip");
    fs.writeFileSync(
      zipPath,
      storedZip([
        { name: "model.pth", data: pthV1 },
        { name: "extra.txt", data: Buffer.from("first note") },
      ]),
    );
    age(zipPath, clock.now - 10_000);
    voices.registry.start();
    const dest = path.join(root, "gamma");
    expect(fs.readFileSync(path.join(dest, "model.pth")).equals(pthV1)).toBe(true);
    const markerBefore = fs.readFileSync(path.join(dest, ".stream-cleric-unpacked.json"), "utf8");
    // The replacement's second entry is deflate garbage: listing and the
    // size checks pass, but reading the member fails after the first entry
    // has already been read — the midway failure that used to strand the
    // folder with the old voice deleted and the new one half-written.
    fs.writeFileSync(
      zipPath,
      storedZip([
        { name: "model.pth", data: pthV2 },
        { name: "extra.txt", data: Buffer.alloc(64, 0xff), uncompressed: 100, method: 8 },
      ]),
    );
    age(zipPath, clock.now - 5_000);
    await voices.registry.rescan();
    clock.advance(2_000);
    const listed = voices.registry.view();
    expect(listed.lastNote).toBe("That archive is too large.");
    expect(fs.readFileSync(path.join(dest, "model.pth")).equals(pthV1)).toBe(true);
    expect(fs.readFileSync(path.join(dest, "extra.txt"), "utf8")).toBe("first note");
    expect(fs.readFileSync(path.join(dest, ".stream-cleric-unpacked.json"), "utf8")).toBe(markerBefore);
    expect(fs.readdirSync(root).filter((name) => name.includes("unpack"))).toEqual([]);
    expect(listed.voices.map((voice) => voice.id)).toContain("gamma/model");
    voices.registry.stop();
  });

  it("deletes nothing from a folder an older unpack left behind", async () => {
    const voices = makeVoices();
    const root = voices.folder;
    const dest = path.join(root, "delta");
    fs.mkdirSync(dest);
    fs.writeFileSync(path.join(dest, "precious.txt"), "mine");
    fs.writeFileSync(path.join(dest, "model.pth"), "stale bytes");
    fs.writeFileSync(path.join(dest, ".stream-cleric-unpacked.json"), JSON.stringify({ version: 1, bytes: 1, mtimeMs: 1 }));
    const pth = storedZip([{ name: "archive/data.pkl", data: Buffer.alloc(1100, 5) }]);
    const zipPath = path.join(root, "delta.zip");
    fs.writeFileSync(zipPath, storedZip([{ name: "model.pth", data: pth }]));
    age(zipPath);
    const listed = await voices.registry.rescan();
    expect(fs.readFileSync(path.join(dest, "precious.txt"), "utf8")).toBe("mine");
    expect(fs.readFileSync(path.join(dest, "model.pth")).equals(pth)).toBe(true);
    expect(listed.voices.map((voice) => voice.id)).toContain("delta/model");
    const marker = JSON.parse(fs.readFileSync(path.join(dest, ".stream-cleric-unpacked.json"), "utf8")) as { files?: string[] };
    expect(marker.files).toEqual(["model.pth"]);
  });

  it("says so when a zip matches a folder this app did not unpack", async () => {
    const voices = makeVoices();
    const dest = path.join(voices.folder, "delta");
    fs.mkdirSync(dest);
    fs.writeFileSync(path.join(dest, "precious.txt"), "mine");
    const zipPath = path.join(voices.folder, "delta.zip");
    fs.writeFileSync(zipPath, storedZip([{ name: "model.pth", data: storedZip([{ name: "archive/data.pkl", data: Buffer.alloc(1100, 5) }]) }]));
    age(zipPath);
    const listed = await voices.registry.rescan();
    expect(listed.lastNote).toBe("That archive was left alone. A folder with the same name is already there.");
    expect(fs.readFileSync(path.join(dest, "precious.txt"), "utf8")).toBe("mine");
    expect(fs.existsSync(path.join(dest, "model.pth"))).toBe(false);
  });

  it("ignores a symlink and marks a file that is not a model archive", async () => {
    const voices = makeVoices();
    const outside = path.join(voices.dir, "elsewhere.pth");
    fs.writeFileSync(outside, modelBytes());
    fs.symlinkSync(outside, path.join(voices.folder, "linked.pth"));
    fs.writeFileSync(path.join(voices.folder, "notes.pth"), Buffer.alloc(1200, 7));
    age(path.join(voices.folder, "notes.pth"));
    const listed = await voices.registry.rescan();
    expect(listed.voices.map((voice) => voice.id)).toEqual(["notes"]);
    expect(listed.voices[0]).toMatchObject({ status: "unsafe", note: "This file is not a voice model archive." });
    expect(fs.readFileSync(outside).equals(modelBytes())).toBe(true);
  });

  it("copies a checked file in and refuses an oversized one without reading it", async () => {
    const voices = makeVoices();
    const source = path.join(voices.dir, "incoming.pth");
    writeModel(source);
    const imported = await voices.registry.importFiles([source]);
    expect(imported.ok).toBe(true);
    expect(voices.registry.view().voices.map((voice) => voice.id)).toEqual(["incoming"]);
    const huge = path.join(voices.dir, "huge.pth");
    fs.writeFileSync(huge, "");
    fs.truncateSync(huge, CHARACTER_PTH_MAX_BYTES + 1);
    const refused = await voices.registry.importFiles([huge]);
    expect(refused).toEqual({ ok: false, error: "This file is over the size limit." });
    expect(fs.existsSync(path.join(voices.folder, "huge.pth"))).toBe(false);
    const hostile = path.join(voices.dir, "hostile.zip");
    fs.writeFileSync(hostile, storedZip([{ name: "../outside.txt", data: Buffer.from("nope") }]));
    const blocked = await voices.registry.importFiles([hostile]);
    expect(blocked.ok).toBe(false);
    expect(fs.existsSync(path.join(voices.dir, "outside.txt"))).toBe(false);
    expect(fs.existsSync(path.join(voices.folder, "hostile.zip"))).toBe(false);
  });

  it("asks before a same-named import replaces the file", async () => {
    const voices = makeVoices();
    const first = path.join(voices.dir, "Narrator.pth");
    writeModel(first);
    expect((await voices.registry.importFiles([first])).ok).toBe(true);
    const otherDir = path.join(voices.dir, "other");
    fs.mkdirSync(otherDir);
    const other = path.join(otherDir, "Narrator.pth");
    const bytes = Buffer.from(modelBytes());
    bytes[bytes.length - 1] = 9;
    fs.writeFileSync(other, bytes);
    const refused = await voices.registry.importFiles([other]);
    expect(refused).toMatchObject({ ok: false, error: "A voice file with that name is already in the folder.", conflicts: ["Narrator.pth"] });
    expect(fs.readFileSync(path.join(voices.folder, "Narrator.pth")).equals(modelBytes())).toBe(true);
    const robot = path.join(otherDir, "Robot.pth");
    writeModel(robot);
    const mixed = await voices.registry.importFiles([other, robot]);
    expect(mixed).toMatchObject({ ok: false, conflicts: ["Narrator.pth"] });
    expect(fs.readFileSync(path.join(voices.folder, "Narrator.pth")).equals(modelBytes())).toBe(true);
    expect(voices.registry.view().voices.map((voice) => voice.id)).toContain("Robot");
    expect((await voices.registry.importFiles([other], true)).ok).toBe(true);
    expect(fs.readFileSync(path.join(voices.folder, "Narrator.pth")).equals(bytes)).toBe(true);
  });

  it("treats a same-size index swap as a new file the inspection never saw", async () => {
    const voices = makeVoices();
    const pth = path.join(voices.folder, "alpha.pth");
    const index = path.join(voices.folder, "alpha.index");
    writeModel(pth);
    fs.writeFileSync(index, Buffer.alloc(32, 2));
    age(pth);
    age(index);
    await voices.registry.rescan();
    voices.registry.noteInspection("alpha", { sr: 48_000, version: "v2", f0: true, indexOk: true });
    expect(voices.registry.storedInspection("alpha")).toEqual({ sr: 48_000, version: "v2", f0: true, indexOk: true });
    // Same byte size, different index, newer mtime: the stored inspection
    // was taken against the old index and must stop reading as current.
    const inspectedMtime = fs.statSync(index).mtimeMs;
    fs.writeFileSync(index, Buffer.alloc(32, 9));
    expect(fs.statSync(index).mtimeMs).not.toBe(inspectedMtime);
    expect(voices.registry.storedInspection("alpha")).toBeNull();
    const cache = JSON.parse(fs.readFileSync(voices.cache, "utf8")) as { voices: Record<string, { indexMtimeMs?: number }> };
    expect(cache.voices.alpha?.indexMtimeMs).toBe(inspectedMtime);
  });

  it("waits again when a file is rewritten at the same size", async () => {
    const clock = new FakeClock();
    const voices = makeVoices(clock, new FakeWatch());
    const file = path.join(voices.folder, "alpha.pth");
    writeModel(file);
    age(file, clock.now - 500);
    await voices.registry.rescan();
    expect(voices.registry.view().voices).toEqual([]);
    // A same-size rewrite (a re-exported model) bumps only the mtime. The
    // stability gate used to compare sizes alone and list it mid-write.
    fs.writeFileSync(file, storedZip([{ name: "archive/data.pkl", data: Buffer.alloc(1100, 2) }]));
    expect(fs.statSync(file).size).toBe(modelBytes().length);
    age(file, clock.now);
    clock.advance(2_000);
    await voices.registry.rescan();
    expect(voices.registry.view().voices).toEqual([]);
    clock.advance(2_000);
    await voices.registry.rescan();
    expect(voices.registry.view().voices.map((voice) => voice.id)).toEqual(["alpha"]);
  });

  it("flags two same-named files inside one import batch instead of overwriting", async () => {
    const voices = makeVoices();
    const dirA = path.join(voices.dir, "a");
    const dirB = path.join(voices.dir, "b");
    fs.mkdirSync(dirA);
    fs.mkdirSync(dirB);
    const first = path.join(dirA, "Narrator.pth");
    const second = path.join(dirB, "Narrator.pth");
    writeModel(first);
    const otherBytes = storedZip([{ name: "archive/data.pkl", data: Buffer.alloc(1100, 2) }]);
    fs.writeFileSync(second, otherBytes);
    const result = await voices.registry.importFiles([first, second]);
    expect(result).toMatchObject({ ok: false, conflicts: ["Narrator.pth"], added: 1 });
    expect(fs.readFileSync(path.join(voices.folder, "Narrator.pth")).equals(modelBytes())).toBe(true);
    expect((await voices.registry.importFiles([first, second], true)).ok).toBe(true);
    expect(fs.readFileSync(path.join(voices.folder, "Narrator.pth")).equals(otherBytes)).toBe(true);
  });

  it("reports how many new files a conflicting import still added", async () => {
    const voices = makeVoices();
    const first = path.join(voices.dir, "Narrator.pth");
    writeModel(first);
    expect((await voices.registry.importFiles([first])).ok).toBe(true);
    const otherDir = path.join(voices.dir, "other");
    fs.mkdirSync(otherDir);
    const other = path.join(otherDir, "Narrator.pth");
    const robot = path.join(otherDir, "Robot.pth");
    writeModel(other);
    writeModel(robot);
    const mixed = await voices.registry.importFiles([other, robot]);
    expect(mixed).toMatchObject({ ok: false, conflicts: ["Narrator.pth"], added: 1 });
    expect(voices.registry.view().voices.map((voice) => voice.id)).toContain("Robot");
  });

  it("does not spawn a process to scan", async () => {
    const voices = makeVoices();
    writeModel(path.join(voices.folder, "alpha.pth"));
    age(path.join(voices.folder, "alpha.pth"));
    await voices.registry.rescan();
    expect(voices.registry.view().voices.map((voice) => voice.id)).toEqual(["alpha"]);
    const source = fs.readFileSync("src/main/tts/character-voices.ts", "utf8");
    expect(source).not.toMatch(/child_process|\bspawn\(|\bexecFile\(|\bfork\(/);
    expect(fs.readFileSync("src/shared/character-voice.ts", "utf8")).not.toMatch(/from "node:/);
  });

  it("shows the folder on the speech panel and a read-only list", async () => {
    const dir = tempDir();
    const folder = path.join(dir, "voices");
    fs.mkdirSync(folder);
    writeModel(path.join(folder, "alpha.pth"));
    age(path.join(folder, "alpha.pth"));
    fs.writeFileSync(path.join(dir, "tts.json"), JSON.stringify({ characterVoicesDir: folder, characterVoice: "gone" }));
    const engine = new ChatOverlayEngine(fakeContext(dir));
    engines.push(engine);
    const panel = await engine.panel();
    expect(panel.characters.folder).toBe(folder);
    expect(panel.characters.runtime.phase).toBe("idle");
    expect(panel.characters.voices.map((voice) => voice.id).sort()).toEqual(["alpha", "gone"]);
    expect(panel.characters.voices.find((voice) => voice.id === "gone")?.label).toBe("gone (missing)");
    const html = renderToStaticMarkup(createElement(TtsView, { panel }));
    expect(html).toContain('data-testid="character-voices"');
    expect(html).toContain("Character voices (experimental)");
    expect(html).toContain("None (plain voice)");
    expect(html).toContain(">alpha<");
    expect(html).toContain("gone (missing)");
    expect(html).toContain(CHARACTER_SETUP_HINT);
    expect(html).toContain(CHARACTER_RIGHTS_NOTE);
    expect(html).toContain("Set up character voices");
    expect(html).toContain("does not provide or link the base model files");
    expect(html).toContain("about 400 MB for CPU");
    expect(html).toContain("Up to 3 voices stay loaded for instant use; others take a few seconds on first use.");
    expect(html).toContain('data-testid="character-pool-note"');
    expect(html).toContain('data-testid="character-warm-note"');
    expect(html).toContain("Keeping the voice engine warm uses about 0.5 GB of graphics memory (VRAM) while Stream Cleric is open, so the first character line is fast. It releases automatically after an hour with no character lines.");
    expect(html).not.toContain("huggingface.co");
    expect(html).toContain("Download and install");
    expect(html).toContain("Add character voice");
    expect(html).toContain("Rescan");
    expect(html).not.toContain("Hear it");
    const external: TtsPanel = { ...panel, mode: "external" };
    const hidden = renderToStaticMarkup(createElement(TtsView, { panel: external }));
    expect(hidden).not.toContain('data-testid="character-voices"');
  });

  it("previews an unsaved pitch without saving it, and speaks the plain wav when the engine is not set up", async () => {
    const sample = Buffer.alloc(64, 3);
    sample.write("RIFF", 0);
    setSpeechProcessRunner(async (_bin, args) => {
      const index = args.indexOf("-w");
      const output = index >= 0 ? args[index + 1] ?? "" : "";
      if (output) fs.writeFileSync(output, sample);
      return { error: "" };
    });
    const dir = tempDir();
    await saveTtsSettings(ttsSettingsPath(dir), {
      ...DEFAULT_BUILTIN_TTS,
      engine: "espeak",
      outputDeviceId: "speakers",
      characterVoice: "",
      characterPitch: 1,
    });
    const before = fs.readFileSync(ttsSettingsPath(dir), "utf8");
    const played: Buffer[] = [];
    const ctx = fakeContext(dir);
    ctx.emit = (event) => {
      if (event.type === "tts-play-local") played.push(Buffer.from(event.wavBase64, "base64"));
    };
    const engine = new ChatOverlayEngine(ctx);
    engines.push(engine);
    await engine.previewCharacterVoice({ voiceId: "Narrator", pitch: 7 });
    const start = Date.now();
    while (played.length === 0 || (await engine.panel()).characters.lastNote !== CHARACTER_SETUP_HINT) {
      if (Date.now() - start > 4_000) throw new Error("preview did not fall back");
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(played[0]?.equals(sample)).toBe(true);
    expect(fs.readFileSync(ttsSettingsPath(dir), "utf8")).toBe(before);
    const characterLines = ctx.log.lines.filter((line) => line.includes("speech character voice"));
    expect(characterLines.some((line) => line.includes("\"code\":\"model\"") && line.includes("Narrator"))).toBe(true);
    expect(characterLines.join("\n")).not.toMatch(/[\\/]/);
  });
});

describe("launch voice decision", () => {
  it("keeps the assigned voice resident when it locates", () => {
    expect(launchWarmDecision("alpha", ["alpha", "beta"])).toEqual({ voiceId: "alpha", evict: false });
  });

  it("picks the first locatable stand-in when no voice is assigned", () => {
    expect(launchWarmDecision("", ["beta", "gamma"])).toEqual({ voiceId: "beta", evict: true });
    // An assigned voice that does not locate is not resident: a stand-in is
    // warmed and dropped instead.
    expect(launchWarmDecision("missing", ["beta"])).toEqual({ voiceId: "beta", evict: true });
  });

  it("warms nothing when no voice locates", () => {
    expect(launchWarmDecision("", [])).toBeNull();
    expect(launchWarmDecision("", ["../outside", ""])).toBeNull();
    expect(launchWarmDecision("gone", [])).toBeNull();
  });
});

describe("launch and settings voice warm-up", () => {
  const readyView = { phase: "ready", installed: true, baseModels: "ready" };

  function launchEngine(
    dir: string,
    runtimeReady: boolean,
    calls: string[],
    options: { characterVoice?: string; locatable?: readonly string[]; askVoices?: readonly string[] } = {},
  ): ChatOverlayEngine {
    fs.writeFileSync(ttsSettingsPath(dir), JSON.stringify({ characterVoice: options.characterVoice ?? "" }));
    if (options.askVoices?.length) {
      const profiles = options.askVoices.map((voiceId, index) => {
        const profile = newAskProfile(index === 0 ? "ask" : `ask${index}`);
        profile.personas[0]!.characterVoice = voiceId;
        return profile;
      });
      fs.writeFileSync(path.join(dir, "ask.json"), JSON.stringify({ v: 2, profiles }));
    }
    const engine = new ChatOverlayEngine(fakeContext(dir));
    engines.push(engine);
    const internals = engine as unknown as {
      characterRuntime: { view(): { phase: string; installed: boolean; baseModels: string } };
      characterVoiceIds(): string[];
      characterService: {
        locates(id: string): boolean;
        warmResident(id: string): Promise<void>;
        warmStandIn(id: string): Promise<void>;
        clearResident(): void;
      };
    };
    const locatable = [...(options.locatable ?? [])];
    internals.characterRuntime.view = () => (runtimeReady ? readyView : { phase: "idle", installed: false, baseModels: "missing" });
    internals.characterVoiceIds = () => locatable;
    internals.characterService.locates = (id) => locatable.includes(id);
    internals.characterService.warmResident = async (id) => {
      calls.push(`resident:${id}`);
    };
    internals.characterService.warmStandIn = async (id) => {
      calls.push(`stand-in:${id}`);
    };
    internals.characterService.clearResident = () => undefined;
    return engine;
  }

  function recordWarm(engine: ChatOverlayEngine, calls: string[]): void {
    const internals = engine as unknown as {
      characterRuntime: { view(): { phase: string; installed: boolean; baseModels: string } };
      characterService: { warmResident(id: string): Promise<void>; clearResident(): void };
    };
    internals.characterRuntime.view = () => readyView;
    internals.characterService.warmResident = async (id) => {
      calls.push(id);
    };
    internals.characterService.clearResident = () => {
      calls.push("clear");
    };
  }

  it("keeps the Speech voice resident and leaves Ask character voices alone", () => {
    const calls: string[] = [];
    const engine = launchEngine(tempDir(), true, calls, {
      characterVoice: "alpha",
      locatable: ["alpha", "beta", "gamma"],
      askVoices: ["beta", "gamma", "delta"],
    });
    engine.warmLaunchVoice();
    // The Ask characters naming beta, gamma, and delta no longer warm at launch.
    expect(calls).toEqual(["resident:alpha"]);
  });

  it("warms a stand-in and drops it when no Speech voice is selected", () => {
    const calls: string[] = [];
    const engine = launchEngine(tempDir(), true, calls, { locatable: ["beta", "alpha"] });
    engine.warmLaunchVoice();
    expect(calls).toEqual(["stand-in:beta"]);
  });

  it("warms nothing when no voice locates", () => {
    const calls: string[] = [];
    const engine = launchEngine(tempDir(), true, calls, { characterVoice: "gone", locatable: [] });
    engine.warmLaunchVoice();
    expect(calls).toEqual([]);
  });

  it("does nothing until the engine is installed and ready", () => {
    const calls: string[] = [];
    const engine = launchEngine(tempDir(), false, calls, { characterVoice: "alpha", locatable: ["alpha"] });
    engine.warmLaunchVoice();
    expect(calls).toEqual([]);
  });

  it("warms a newly registered voice as the resident, first in scan order", async () => {
    const dir = tempDir();
    const folder = path.join(dir, "voices");
    fs.mkdirSync(folder);
    fs.writeFileSync(ttsSettingsPath(dir), JSON.stringify({ characterVoicesDir: folder, characterVoice: "" }));
    const engine = new ChatOverlayEngine(fakeContext(dir));
    engines.push(engine);
    const calls: string[] = [];
    recordWarm(engine, calls);
    await engine.characterVoices("list");
    expect(calls).toEqual([]);
    writeModel(path.join(folder, "beta.pth"));
    writeModel(path.join(folder, "alpha.pth"));
    age(path.join(folder, "beta.pth"));
    age(path.join(folder, "alpha.pth"));
    await engine.characterVoices("rescan");
    // Two new voices appear; the first in the voices view order is warmed.
    expect(calls).toEqual(["alpha"]);
    // An import that registers a new voice warms it the same way.
    calls.length = 0;
    const picked = path.join(dir, "picked", "gamma.pth");
    writeModel(picked);
    await engine.importCharacterVoices([picked]);
    expect(calls).toEqual(["gamma"]);
  });

  it("warms a voice chosen on the Speech page and clears the designation on None", async () => {
    const dir = tempDir();
    const folder = path.join(dir, "voices");
    fs.mkdirSync(folder);
    writeModel(path.join(folder, "alpha.pth"));
    age(path.join(folder, "alpha.pth"));
    fs.writeFileSync(ttsSettingsPath(dir), JSON.stringify({ characterVoicesDir: folder, characterVoice: "" }));
    const engine = new ChatOverlayEngine(fakeContext(dir));
    engines.push(engine);
    const calls: string[] = [];
    recordWarm(engine, calls);
    await engine.saveTts({ characterVoice: "alpha" });
    expect(calls).toEqual(["alpha"]);
    await engine.saveTts({ characterVoice: "" });
    expect(calls).toEqual(["alpha", "clear"]);
  });
});

describe("character voice wording", () => {
  it("keeps franchise names out of the feature's code, tests, and design doc", () => {
    const files = [
      "docs/design/character-voices.md",
      "src/shared/character-voice.ts",
      "src/main/tts/character-voices.ts",
      "src/main/ipc/character-voice.ts",
      "src/main/tts/builtin.ts",
      "src/renderer/components/TtsView.tsx",
      "src/renderer/components/AskView.tsx",
      "src/renderer/components/CharacterVoicePicker.tsx",
      "src/shared/ask-ai.ts",
      "src/main/ask-service.ts",
      "src/shared/rvc-release.ts",
      "src/main/tts/rvc-runtime.ts",
      "src/main/tts/rvc-archive.ts",
      "src/main/tts/rvc-install-support.ts",
      "src/main/tts/rvc-installed.ts",
      "docs/tts.md",
      "docs/character-voices-release.md",
      "helper/rvc/THIRD_PARTY_NOTICES.md",
    ];
    const banned = /\b(disney|mickey|mario|pokemon|pikachu|genshin|naruto|elsa|batman|simpson|spongebob)\b/i;
    for (const file of files) {
      expect(fs.readFileSync(file, "utf8"), file).not.toMatch(banned);
    }
  });
});

describe("character voice channel", () => {
  it("checks the action and leaves a cancelled import as a list", async () => {
    const calls: string[] = [];
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    const deps = {
      ipc: { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, fn) },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      shell: { openPath: async () => "" },
      runtime: {
        characterVoices: async (op: string) => {
          calls.push(op);
          return { characters: { folder: "/voices" } };
        },
        importCharacterVoices: async () => {
          calls.push("copied");
          return {};
        },
      },
    } as unknown as WindowIpc;
    registerCharacterVoiceIpc(deps);
    const handler = handlers.get("app:character-voice");
    if (!handler) throw new Error("handler missing");
    await expect(handler({}, "browse")).rejects.toThrow("That character voice action is not available.");
    await handler({}, "import");
    expect(calls).toEqual(["list"]);
    calls.length = 0;
    (deps.dialog.showOpenDialog as (options: unknown) => Promise<{ canceled: boolean; filePaths: string[] }>) = async () => ({ canceled: false, filePaths: ["/tmp/sample.pth"] });
    await handler({}, "import");
    expect(calls).toEqual(["copied"]);
  });

  it("asks before a same-named import replaces a file", async () => {
    const calls: string[] = [];
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    const dialog = {
      showOpenDialog: async () => ({ canceled: false, filePaths: ["/tmp/Narrator.pth", "/tmp/Robot.pth"] }),
      showMessageBox: async () => ({ response: 1 }),
    };
    let replaced: string[] = [];
    const deps = {
      ipc: { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, fn) },
      dialog,
      shell: { openPath: async () => "" },
      runtime: {
        characterVoices: async () => {
          calls.push("list");
          return { characters: { folder: "/voices" } };
        },
        importCharacterVoices: async (paths: readonly string[], replace?: boolean) => {
          calls.push(replace ? "replaced" : "first");
          if (!replace) throw new CharacterImportConflict(["Narrator.pth"]);
          replaced = [...paths];
          return {};
        },
      },
    } as unknown as WindowIpc;
    registerCharacterVoiceIpc(deps);
    const handler = handlers.get("app:character-voice");
    if (!handler) throw new Error("handler missing");
    await handler({}, "import");
    expect(calls).toEqual(["first", "list"]);
    dialog.showMessageBox = async () => ({ response: 0 });
    calls.length = 0;
    await handler({}, "import");
    expect(calls).toEqual(["first", "replaced"]);
    expect(replaced).toEqual(["/tmp/Narrator.pth"]);
  });

  it("says the other picked files were already added in the keep-existing prompt", async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    let prompt: { message?: string; detail?: string } = {};
    const deps = {
      ipc: { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, fn) },
      dialog: {
        showOpenDialog: async () => ({ canceled: false, filePaths: ["/tmp/Narrator.pth", "/tmp/Robot.pth"] }),
        showMessageBox: async (options: { message?: string; detail?: string }) => {
          prompt = options;
          return { response: 1 };
        },
      },
      shell: { openPath: async () => "" },
      runtime: {
        characterVoices: async () => ({ characters: { folder: "/voices" } }),
        importCharacterVoices: async () => {
          throw new CharacterImportConflict(["Narrator.pth"], 1);
        },
      },
    } as unknown as WindowIpc;
    registerCharacterVoiceIpc(deps);
    const handler = handlers.get("app:character-voice");
    if (!handler) throw new Error("handler missing");
    await handler({}, "import");
    expect(prompt.message).toBe("Replace the voice file already in the folder?");
    expect(prompt.detail).toContain("Narrator.pth");
    expect(prompt.detail).toContain("The other file you picked was already added.");
  });

  it("previews a voice id and a pitch, and refuses a path", async () => {
    const calls: string[] = [];
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    const deps = {
      ipc: { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, fn) },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      shell: { openPath: async () => "" },
      runtime: {
        previewCharacterVoice: async (input: { voiceId: string; pitch: number; text: string }) => {
          calls.push(`${input.voiceId}:${input.pitch}:${input.text}`);
          return {};
        },
      },
    } as unknown as WindowIpc;
    registerCharacterVoiceIpc(deps);
    const handler = handlers.get("app:character-voice");
    if (!handler) throw new Error("handler missing");
    await handler({}, "preview", { voiceId: "Narrator", pitch: 3 });
    expect(calls).toEqual(["Narrator:3:"]);
    await expect(handler({}, "preview", { voiceId: "../outside" })).rejects.toThrow("That character voice is not available.");
    await expect(handler({}, "preview", { voiceId: "C:\\voices\\sample" })).rejects.toThrow("That character voice is not available.");
    await expect(handler({}, "preview", { pitch: "high" })).rejects.toThrow("That pitch is not available.");
  });
});

describe("character engine ready predicate (05-I1)", () => {
  it("is the one verdict every caller shares, including a mid-setup phase", () => {
    expect(characterEngineReady({ installed: true, baseModels: "ready", phase: "ready" })).toBe(true);
    expect(characterEngineReady({ installed: true, baseModels: "ready", phase: "downloading" })).toBe(false);
    expect(characterEngineReady({ installed: true, baseModels: "missing", phase: "ready" })).toBe(false);
    expect(characterEngineReady({ installed: false, baseModels: "ready", phase: "ready" })).toBe(false);
    expect(characterEngineReady(undefined)).toBe(false);
  });

  it("convertCharacter asks the shared predicate instead of hand-rolling a subset", () => {
    // convertCharacter is private on the chat stage and its runtime view is not
    // injectable, so — like the no-spawn scan above — this pins the call in source.
    // The hand-rolled subset it replaces passed a view whose phase was not
    // "ready" as long as the marker and base models looked staged.
    const source = fs.readFileSync("src/main/stages/chat.ts", "utf8");
    const start = source.indexOf("private async convertCharacter");
    const end = source.indexOf("private characterPanel", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    expect(body).toContain("characterEngineReady(runtime)");
    expect(body).not.toContain("runtime.baseModels !==");
    expect(body).not.toContain("!runtime.installed");
  });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-voices-"));
  dirs.push(dir);
  return dir;
}

function makeVoices(clock?: FakeClock, watch?: FakeWatch): { dir: string; folder: string; cache: string; registry: CharacterVoices } {
  const dir = tempDir();
  const folder = path.join(dir, "voices");
  fs.mkdirSync(folder);
  const registry = new CharacterVoices({
    settings: () => ({ characterVoice: "", characterVoicesDir: folder }),
    cacheFile: path.join(dir, "character-voices.json"),
    now: clock ? () => clock.now : undefined,
    schedule: clock ? (ms, fn) => clock.schedule(ms, fn) : undefined,
    watch: watch ? (target, onEvent) => watch.watch(target, onEvent) : undefined,
  });
  return { dir, folder, cache: path.join(dir, "character-voices.json"), registry };
}

function modelBytes(): Buffer {
  return storedZip([{ name: "archive/data.pkl", data: Buffer.alloc(1100, 1) }]);
}

function writeModel(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, modelBytes());
}

function age(file: string, when = Date.now() - 10_000): void {
  const stamp = new Date(when);
  fs.utimesSync(file, stamp, stamp);
}

function storedZip(entries: { name: string; data: Buffer; uncompressed?: number; external?: number; method?: number }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const crc = crc32(entry.data);
    const uncompressed = entry.uncompressed ?? entry.data.length;
    const header = Buffer.alloc(30 + name.length);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(entry.method ?? 0, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(entry.data.length, 18);
    header.writeUInt32LE(uncompressed, 22);
    header.writeUInt16LE(name.length, 26);
    name.copy(header, 30);
    const chunk = Buffer.concat([header, entry.data]);
    locals.push(chunk);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.method ?? 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(uncompressed, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(entry.external ?? 0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += chunk.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

class FakeClock {
  now = Date.now();
  private timers: { at: number; fn: () => void; cancel: boolean }[] = [];

  schedule(ms: number, fn: () => void): () => void {
    const item = { at: this.now + ms, fn, cancel: false };
    this.timers.push(item);
    return () => {
      item.cancel = true;
    };
  }

  advance(ms: number): void {
    this.now += ms;
    for (let guard = 0; guard < 8; guard += 1) {
      const due = this.timers.filter((item) => !item.cancel && item.at <= this.now);
      if (due.length === 0) return;
      this.timers = this.timers.filter((item) => item.cancel || item.at > this.now);
      for (const item of due) item.fn();
    }
  }
}

class FakeWatch {
  private listeners = new Map<string, () => void>();

  watch(dir: string, onEvent: () => void): { close(): void } {
    this.listeners.set(dir, onEvent);
    return {
      close: () => {
        if (this.listeners.get(dir) === onEvent) this.listeners.delete(dir);
      },
    };
  }

  fire(dir: string): void {
    this.listeners.get(dir)?.();
  }
}

function fakeContext(dir: string): AppContext {
  return {
    host: new DeskHost(),
    log: new Logger(null),
    settings: new SettingsStore(dir),
    tokens: {} as AppContext["tokens"],
    chat: new ChatBus(),
    server: new OverlayServer(() => [], new Logger(null)),
    helix: {} as AppContext["helix"],
    auth: {} as AppContext["auth"],
    emit: () => undefined,
    version: "0.32.0",
    badgeImage: () => null,
  };
}
