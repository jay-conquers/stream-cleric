import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import { BuiltinSpeech } from "../src/main/tts/builtin";
import { Logger } from "../src/shared/logger";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { electronUserDataDir, usePathHost, type PathHost } from "../src/shared/paths";
import { voiceFileUrl } from "../src/shared/piper-voices";
import { CHARACTER_PREVIEW_LINE } from "../src/shared/character-voice";
import { ASK_CHARACTER_PLAIN } from "../src/shared/ask-ai";
import type { AppContext } from "../src/main/stages/types";
import { testAuth } from "./helpers/overlay-auth";

const VOICE_ID = "test-voice";
const MODEL_NAME = "test.onnx";
const MODEL_BYTES = Buffer.from("fake onnx model");
const CONFIG_BYTES = Buffer.from(JSON.stringify({
  inference: { length_scale: 0.75, noise_scale: 0.33, noise_w: 0.44 },
}));
const CATALOG = JSON.stringify({
  [VOICE_ID]: {
    name: "Test Voice",
    language: { code: "en_US", name_english: "English" },
    quality: "medium",
    speaker_id_map: { tester: 0 },
    files: {
      [MODEL_NAME]: { size_bytes: MODEL_BYTES.length },
      [`${MODEL_NAME}.json`]: { size_bytes: CONFIG_BYTES.length },
    },
  },
});

const servers: OverlayServer[] = [];
const engines: ChatOverlayEngine[] = [];
const dirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  usePathHost(null);
  for (const engine of engines) await engine.stop();
  engines.length = 0;
  for (const server of servers) await server.stop();
  servers.length = 0;
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("voice library preview and download", () => {
  it("previews with the candidate model and leaves the saved speech voice untouched", async () => {
    const { engine, modelPath } = await setup();
    await engine.saveTts({
      mode: "builtin",
      modelPath: "/voices/original.onnx",
      speakerName: "Original",
      lengthScale: 1.25,
      noiseScale: 0.11,
      noiseW: 0.22,
      scalesCustom: true,
    });
    await engine.libraryOp("catalog");
    await engine.command("pause");
    const speak = vi.spyOn(BuiltinSpeech.prototype, "speakDirect");

    const panel = await engine.libraryOp("preview", VOICE_ID);

    expect(panel.ok).toBe(true);
    const saved = engine.readTts();
    expect(saved.modelPath).toBe("/voices/original.onnx");
    expect(saved.speakerName).toBe("Original");
    expect(saved.lengthScale).toBe(1.25);
    expect(saved.noiseScale).toBe(0.11);
    expect(saved.noiseW).toBe(0.22);
    expect(saved.scalesCustom).toBe(true);
    expect(fs.existsSync(modelPath)).toBe(true);

    const lines = speak.mock.calls.at(-1)?.[0] as {
      text: string;
      preview?: boolean;
      ask?: { modelPath?: string; voice?: string; characterVoice?: string };
    }[] | undefined;
    expect(lines?.[0]?.text).toBe(CHARACTER_PREVIEW_LINE);
    expect(lines?.[0]?.preview).toBe(true);
    expect(lines?.[0]?.ask?.modelPath).toBe(modelPath);
    expect(lines?.[0]?.ask?.voice).toBe("tester");
    expect(lines?.[0]?.ask?.characterVoice).toBe(ASK_CHARACTER_PLAIN);
  });

  it("downloads without selecting the voice", async () => {
    const { engine, modelPath } = await setup();
    await engine.saveTts({
      mode: "builtin",
      modelPath: "/voices/original.onnx",
      speakerName: "Original",
      lengthScale: 1.25,
      noiseScale: 0.11,
      noiseW: 0.22,
      scalesCustom: true,
    });
    await engine.libraryOp("catalog");

    const panel = await engine.libraryOp("download-voice", VOICE_ID);

    expect(panel.ok).toBe(true);
    expect(fs.existsSync(modelPath)).toBe(true);
    const saved = engine.readTts();
    expect(saved.modelPath).toBe("/voices/original.onnx");
    expect(saved.speakerName).toBe("Original");
    expect(saved.lengthScale).toBe(1.25);
    expect(saved.noiseScale).toBe(0.11);
    expect(saved.noiseW).toBe(0.22);
    expect(saved.scalesCustom).toBe(true);
    expect(panel.library.installed.find((item) => item.id === VOICE_ID)?.path).toBe(modelPath);
  });

  it("keeps explicit Speech-page selection saving the model and its scales", async () => {
    const { engine, modelPath } = await setup();
    await engine.saveTts({
      mode: "builtin",
      modelPath: "/voices/original.onnx",
      speakerName: "Original",
      lengthScale: 1.25,
      noiseScale: 0.11,
      noiseW: 0.22,
      scalesCustom: false,
    });
    await engine.libraryOp("catalog");

    const panel = await engine.libraryOp("use-voice", VOICE_ID);

    expect(panel.ok).toBe(true);
    const saved = engine.readTts();
    expect(saved.modelPath).toBe(modelPath);
    expect(saved.lengthScale).toBe(0.75);
    expect(saved.noiseScale).toBe(0.33);
    expect(saved.noiseW).toBe(0.44);
    expect(saved.scalesCustom).toBe(false);
  });
});

async function setup(): Promise<{ engine: ChatOverlayEngine; modelPath: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-voice-library-"));
  dirs.push(dir);
  const host: PathHost = { platform: process.platform, homedir: dir, env: {} };
  usePathHost(host);
  const bus = new ChatBus();
  const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
  servers.push(server);
  const engine = new ChatOverlayEngine(fakeContext(dir, bus, server), fakeFetch());
  engines.push(engine);
  const modelPath = path.join(electronUserDataDir(host), "tts", "voices", VOICE_ID, MODEL_NAME);
  return { engine, modelPath };
}

function fakeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === voiceFileUrl("voices.json")) return new Response(CATALOG, { status: 200 });
    if (url === voiceFileUrl(MODEL_NAME)) return new Response(MODEL_BYTES, { status: 200 });
    if (url === voiceFileUrl(`${MODEL_NAME}.json`)) return new Response(CONFIG_BYTES, { status: 200 });
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
}

function fakeContext(dir: string, chat: ChatBus, server: OverlayServer): AppContext {
  return {
    host: new DeskHost(),
    log: new Logger(null),
    settings: new SettingsStore(dir),
    tokens: {} as AppContext["tokens"],
    chat,
    server,
    helix: {} as AppContext["helix"],
    auth: {} as AppContext["auth"],
    emit: () => {},
    version: "0.3.2",
    badgeImage: () => null,
  };
}
