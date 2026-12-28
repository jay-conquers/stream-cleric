import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { WhisperRuntime } from "../src/main/highlights/whisper-runtime";
import type { WhisperModelFetchRequest, WhisperModelFetchResult } from "../src/main/highlights/whisper-fetch";
import { whisperKeysPath } from "../src/main/highlights/whisper-keys";
import { defaultHighlights, type HighlightsSettings } from "../src/shared/highlights";
import { registerHighlightsIpc } from "../src/main/ipc/highlights";
import type { WindowIpc } from "../src/main/ipc/types";
import { expectPrivateMode } from "./expect-mode";
import { flushDurableWrites } from "../src/shared/durable-write";

const TOKEN = "hf_SENTINEL_TOKEN_VALUE_0123456789";
const dirs: string[] = [];

afterEach(async () => {
  await flushDurableWrites();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-hf-setup-"));
  dirs.push(dir);
  return dir;
}

const fakeMedia = { probe: async () => ({ ok: false, message: "unused" }), run: async () => ({ ok: true, code: 0, stdout: "", stderr: "" }) } as unknown as MediaRunner;
const fakeWhisper = { transcribe: async () => ({ ok: true as const, segments: [] }) } as unknown as WhisperHelper;

interface RigOptions {
  installed?: boolean;
  present?: boolean;
  model?: "small" | "base";
  ensure?: () => Promise<{ ok: true; python: string } | { ok: false; code: "offline"; message: string }>;
  fetched?: WhisperModelFetchResult;
  afterFetchPresent?: boolean;
}

function rig(options: RigOptions = {}) {
  const configDir = tempDir();
  const modelsRoot = tempDir();
  let installed = options.installed ?? true;
  let present = options.present ?? true;
  const fetchCalls: WhisperModelFetchRequest[] = [];
  const settings = (): HighlightsSettings => ({ ...defaultHighlights(), whisperModel: options.model ?? "small" });
  const runtime = {
    rootDir: () => modelsRoot,
    isInstalled: () => installed,
    modelPresent: () => present,
    ensureInstalled: async () => {
      if (options.ensure) return options.ensure();
      installed = true;
      return { ok: true as const, python: "/provisioned/env/python3" };
    },
  } as unknown as WhisperRuntime;
  const service = new HighlightsService({
    configDir,
    settings,
    media: fakeMedia,
    whisper: fakeWhisper,
    runtime,
    fetchModel: async (request) => {
      fetchCalls.push(request);
      const result: WhisperModelFetchResult = options.fetched ?? { ok: true };
      if (result.ok) present = options.afterFetchPresent ?? true;
      return result;
    },
  });
  return { service, configDir, modelsRoot, fetchCalls, runtime };
}

describe("highlights transcription setup", () => {
  it("reports the environment, model, and token state without the token", async () => {
    const { service } = rig({ installed: true, present: false, model: "base" });
    expect(service.transcriptionSetupState()).toEqual({ envInstalled: true, model: "base", modelPresent: false, hasToken: false });
    await service.setHfToken(TOKEN);
    expect(service.transcriptionSetupState()).toEqual({ envInstalled: true, model: "base", modelPresent: false, hasToken: true });
  });

  it("does no fetch work when the environment and the model are both present", async () => {
    const { service, fetchCalls } = rig();
    const progress: string[] = [];
    const result = await service.setupTranscription((step) => progress.push(`${step.phase}:${step.message}`));
    expect(result).toEqual({ ok: true, alreadySetUp: true });
    expect(fetchCalls).toEqual([]);
    expect(progress.at(-1)).toMatch(/^done:/);
    expect(service.transcriptionSetupProgress()).toEqual({ running: false, message: "" });
  });

  it("reports a run that only installed the environment as not already set up", async () => {
    const { service } = rig({ installed: false, present: true });
    const result = await service.setupTranscription();
    expect(result).toEqual({ ok: true, alreadySetUp: false });
    expect(service.transcriptionSetupState()).toMatchObject({ envInstalled: true, modelPresent: true });
  });

  it("fetches the selected model when it is absent, with the provisioned interpreter and the models root", async () => {
    const { service, fetchCalls, modelsRoot } = rig({ present: false });
    const result = await service.setupTranscription();
    expect(result).toEqual({ ok: true, alreadySetUp: false });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]).toMatchObject({ python: "/provisioned/env/python3", model: "small", downloadRoot: modelsRoot, token: "" });
    expect(service.transcriptionSetupState().modelPresent).toBe(true);
  });

  it("gives the fetch the stored token and never returns it in state", async () => {
    const { service, fetchCalls } = rig({ present: false });
    await service.setHfToken(TOKEN);
    const result = await service.setupTranscription();
    expect(result).toEqual({ ok: true, alreadySetUp: false });
    expect(fetchCalls[0]?.token).toBe(TOKEN);
    const surfaces = [service.transcriptionSetupState(), service.transcriptionSetupProgress(), result, await service.setHfToken(TOKEN)];
    for (const surface of surfaces) {
      expect(JSON.stringify(surface)).not.toContain(TOKEN);
    }
  });

  it("surfaces a fetch failure's plain message and leaves the state not set up", async () => {
    const message = "The transcription model could not be downloaded. Check the connection and try again.";
    const { service } = rig({ present: false, fetched: { ok: false, message } });
    const result = await service.setupTranscription();
    expect(result).toEqual({ ok: false, code: "model", message });
    expect(service.transcriptionSetupState().modelPresent).toBe(false);
    expect(service.transcriptionSetupProgress().running).toBe(false);
  });

  it("refuses to call a model present when the fetch reported success but nothing landed", async () => {
    const { service } = rig({ present: false, fetched: { ok: true }, afterFetchPresent: false });
    const result = await service.setupTranscription();
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toContain("did not finish downloading");
  });

  it("surfaces an environment install failure with the runtime's message", async () => {
    const message = "Could not download the transcription runtime. Check the connection and try again. Nothing was installed.";
    const { service, fetchCalls } = rig({ installed: false, ensure: async () => ({ ok: false as const, code: "offline" as const, message }) });
    const result = await service.setupTranscription();
    expect(result).toEqual({ ok: false, code: "offline", message });
    expect(fetchCalls).toEqual([]);
  });

  it("round-trips the token store and keeps the file private and out of settings", async () => {
    const { service, configDir, runtime } = rig();
    expect(await service.setHfToken(TOKEN)).toMatchObject({ hasToken: true });
    const file = whisperKeysPath(configDir);
    expect(fs.readFileSync(file, "utf8")).toContain(TOKEN);
    await flushDurableWrites();
    expectPrivateMode(file, 0o600);
    expect(await service.setHfToken("")).toMatchObject({ hasToken: false });
    expect(fs.readFileSync(file, "utf8")).not.toContain(TOKEN);
    // A fresh service over the same dir reads the same answer: it is on disk.
    const again = new HighlightsService({ configDir, settings: () => defaultHighlights(), media: fakeMedia, whisper: fakeWhisper, runtime });
    expect(again.transcriptionSetupState().hasToken).toBe(false);
  });

  it("keeps the setup progress line free of the token", async () => {
    const { service } = rig({ present: false });
    await service.setHfToken(TOKEN);
    const lines: string[] = [];
    await service.setupTranscription((step) => lines.push(step.message));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toContain(TOKEN);
  });
});

describe("the transcriptions setup IPC channels", () => {
  function register(service: HighlightsService, configDir: string) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerHighlightsIpc({
      ipc: {
        handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(channel, fn),
        on: () => undefined,
      },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      shell: {},
      runtime: {
        settings: { file: path.join(configDir, "settings.json"), load: () => ({ highlights: defaultHighlights() }) },
        log: { warn: () => undefined },
        highlights: () => service,
      },
      requireUpdates: () => {
        throw new Error("no updates in this harness");
      },
    } as unknown as WindowIpc);
    return (channel: string, ...args: unknown[]) => {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`handler missing: ${channel}`);
      return handler({}, ...args);
    };
  }

  it("answers state, progress, setup, and the token write through the window's channels", async () => {
    const { service, configDir } = rig({ present: false });
    const call = register(service, configDir);
    expect(await call("app:highlights-transcription-state")).toMatchObject({ hasToken: false, modelPresent: false });
    expect(await call("app:highlights-transcription-progress")).toEqual({ running: false, message: "" });
    expect(await call("app:highlights-transcription-token", TOKEN)).toMatchObject({ hasToken: true });
    // A non-string from the window clears the token rather than reaching the store.
    expect(await call("app:highlights-transcription-token", { token: TOKEN })).toMatchObject({ hasToken: false });
    expect(await call("app:highlights-transcription-setup")).toEqual({ ok: true, alreadySetUp: false });
    expect(await call("app:highlights-transcription-state")).toMatchObject({ modelPresent: true });
  });
});
