import fs from "node:fs";
import path from "node:path";
import { checksumMatches, PIPER_SHA256 } from "../../shared/piper-release";
import { piperReleaseAsset } from "../../shared/tts-builtin";
import { bytesMatch, parseVoiceCatalog, voiceFileUrl, type CatalogVoice } from "../../shared/piper-voices";
import { extractArchive } from "../../shared/safe-archive";
import { writePrivateBytes } from "../../shared/private-file";
import { jsonObject, parseJsonOrNull } from "../../shared/record";
import type { TtsLibraryView, TtsVoiceChoice } from "../../shared/tts";

const ATTEMPTS = 3;

export class TtsLibrary {
  private busy = false;
  private voices: CatalogVoice[] = [];
  private status: TtsLibraryView = { phase: "idle", received: 0, total: 0, message: "", installed: [] };

  constructor(
    private readonly root: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly arch: string = process.arch,
  ) {
    this.status.installed = this.installed();
  }

  view(): TtsLibraryView {
    return { ...this.status, installed: this.installed() };
  }

  choices(): TtsVoiceChoice[] {
    return this.voices.map((voice) => ({
      id: voice.id,
      name: voice.name,
      language: voice.language,
      languageName: voice.languageName,
      quality: voice.quality,
      speakers: voice.speakers,
    }));
  }

  voice(id: string): CatalogVoice | null {
    return this.voices.find((item) => item.id === id) ?? null;
  }

  async installPiper(): Promise<{ ok: true; bin: string } | { ok: false; error: string }> {
    if (this.busy) return { ok: false, error: "already" };
    const asset = piperReleaseAsset(this.platform, this.arch);
    if (!asset || !PIPER_SHA256[asset.archive]) {
      this.fail("Piper does not publish a build for this computer. Choose a Piper program you already have.");
      return { ok: false, error: this.status.message };
    }
    const ready = this.existingBin(asset.archive);
    if (ready) {
      this.status = { phase: "ready", received: 0, total: 0, message: "Piper is ready.", installed: this.installed() };
      return { ok: true, bin: ready };
    }
    this.busy = true;
    try {
      let last = "Could not download Piper. Check the connection and try again.";
      for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        this.status = { phase: "downloading", received: 0, total: 0, message: attempt === 1 ? "Downloading Piper…" : "Trying the Piper download again…", installed: this.installed() };
        const downloaded = await fetchBytes(asset!.url, this.fetchImpl, (received, total) => {
          this.status = { ...this.status, phase: "downloading", received, total };
        });
        if (!downloaded.ok) {
          last = downloaded.error;
          continue;
        }
        this.status = { ...this.status, phase: "checking", message: "Checking the Piper download…" };
        if (!checksumMatches(asset!.archive, downloaded.bytes)) {
          last = "The Piper download did not match the official checksum.";
          continue;
        }
        this.status = { ...this.status, phase: "extracting", message: "Unpacking Piper…" };
        const installed = installVerifiedArchive(downloaded.bytes, asset.archive, this.piperDir());
        if (!installed.ok) {
          last = installed.error;
          continue;
        }
        this.status = { phase: "ready", received: downloaded.bytes.length, total: downloaded.bytes.length, message: "Piper is ready.", installed: this.installed() };
        return { ok: true, bin: installed.bin };
      }
      this.fail(last);
      return { ok: false, error: last };
    } finally {
      this.busy = false;
    }
  }

  async loadCatalog(): Promise<{ ok: true } | { ok: false; error: string }> {
    const response = await fetchBytes(`${voiceFileUrl("voices.json")}`, this.fetchImpl, () => undefined);
    if (!response.ok) return response;
    try {
      this.voices = parseVoiceCatalog(JSON.parse(new TextDecoder().decode(response.bytes)) as unknown);
    } catch {
      return { ok: false, error: "The voice list could not be read." };
    }
    if (this.voices.length === 0) return { ok: false, error: "The voice list was empty." };
    return { ok: true };
  }

  async downloadVoice(id: string, onFile?: (modelPath: string) => void): Promise<{ ok: true; modelPath: string } | { ok: false; error: string }> {
    if (this.busy) return { ok: false, error: "already" };
    const voice = this.voice(id);
    if (!voice) return { ok: false, error: "Choose a voice from the list first." };
    this.busy = true;
    try {
      const dir = this.voiceDir(voice.id);
      const modelPath = path.join(dir, path.basename(voice.model.path));
      const configPath = path.join(dir, path.basename(voice.config.path));
      this.status = { phase: "downloading", received: 0, total: 0, message: `Downloading ${voice.name}…`, installed: this.installed() };
      const model = await this.fetchChecked(voiceFileUrl(voice.model.path), voice.model);
      if (!model.ok) {
        this.fail(model.error);
        return model;
      }
      const config = await this.fetchChecked(voiceFileUrl(voice.config.path), voice.config);
      if (!config.ok) {
        this.fail(config.error);
        return config;
      }
      await writePrivateBytes(modelPath, Buffer.from(model.bytes));
      await writePrivateBytes(configPath, Buffer.from(config.bytes));
      onFile?.(modelPath);
      this.status = { phase: "ready", received: 0, total: 0, message: `${voice.name} is ready.`, installed: this.installed() };
      return { ok: true, modelPath };
    } finally {
      this.busy = false;
    }
  }

  modelFile(id: string): string | null {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) return null;
    try {
      const file = fs.readdirSync(this.voiceDir(id)).find((name) => name.endsWith(".onnx") && !name.endsWith(".onnx.json"));
      return file ? path.join(this.voiceDir(id), file) : null;
    } catch {
      return null;
    }
  }

  async deleteVoice(id: string): Promise<{ ok: true; modelPath: string } | { ok: false; error: string }> {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) return { ok: false, error: "That voice cannot be removed." };
    const dir = this.voiceDir(id);
    const root = path.resolve(this.voicesDir());
    if (path.resolve(dir) !== root && !path.resolve(dir).startsWith(root + path.sep)) return { ok: false, error: "That voice cannot be removed." };
    await fs.promises.rm(dir, { recursive: true, force: true });
    this.status = { ...this.status, message: "The voice was removed.", installed: this.installed() };
    return { ok: true, modelPath: "" };
  }

  private async fetchChecked(url: string, file: CatalogVoice["model"]): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
    let last = "Could not download that voice. Check the connection and try again.";
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const downloaded = await fetchBytes(url, this.fetchImpl, (received, total) => {
        this.status = { ...this.status, phase: "downloading", received, total, message: attempt === 1 ? this.status.message : "Trying the voice download again…" };
      });
      if (!downloaded.ok) {
        last = downloaded.error;
        continue;
      }
      const matched = bytesMatch(downloaded.bytes, file);
      if (!matched.ok) {
        last = matched.error;
        continue;
      }
      return { ok: true, bytes: downloaded.bytes };
    }
    return { ok: false, error: last };
  }

  private existingBin(archive: string): string | null {
    try {
      const marker = jsonObject(parseJsonOrNull(fs.readFileSync(path.join(this.piperDir(), "installed.json"), "utf8")));
      if (marker?.archive !== archive) return null;
    } catch {
      return null;
    }
    return findPiper(this.piperDir());
  }

  private piperDir(): string {
    return path.join(this.root, "piper");
  }

  private voicesDir(): string {
    return path.join(this.root, "voices");
  }

  private voiceDir(id: string): string {
    return path.join(this.voicesDir(), id);
  }

  private installed(): { id: string; label: string; path?: string }[] {
    try {
      return fs.readdirSync(this.voicesDir(), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^[A-Za-z0-9._-]{1,80}$/.test(entry.name))
        .map((entry) => ({ id: entry.name, label: entry.name, path: this.modelFile(entry.name) ?? "" }));
    } catch {
      return [];
    }
  }

  private fail(message: string): void {
    this.status = { phase: "error", received: 0, total: 0, message, installed: this.installed() };
  }
}

export function installVerifiedArchive(bytes: Uint8Array, archive: string, destDir: string): { ok: true; bin: string } | { ok: false; error: string } {
  if (!checksumMatches(archive, bytes)) return { ok: false, error: "The Piper download did not match the official checksum." };
  const staging = `${destDir}.partial`;
  fs.rmSync(staging, { recursive: true, force: true });
  const extracted = extractArchive(bytes, staging, archive.endsWith(".zip") ? "zip" : "tar.gz");
  if (!extracted.ok) {
    fs.rmSync(staging, { recursive: true, force: true });
    return extracted;
  }
  const bin = findPiper(staging);
  if (!bin) {
    fs.rmSync(staging, { recursive: true, force: true });
    return { ok: false, error: "The Piper archive did not contain the program." };
  }
  if (process.platform !== "win32") fs.chmodSync(bin, 0o755);
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.renameSync(staging, destDir);
  const moved = findPiper(destDir);
  if (!moved) return { ok: false, error: "The Piper archive did not contain the program." };
  fs.writeFileSync(path.join(destDir, "installed.json"), JSON.stringify({ archive }));
  return { ok: true, bin: moved };
}

export async function fetchBytes(
  url: string,
  fetchImpl: typeof fetch,
  onProgress: (received: number, total: number) => void,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  try {
    const response = await fetchImpl(url);
    if (!response.ok) return { ok: false, error: "Could not download the file. Check the connection and try again." };
    const total = Number(response.headers.get("content-length") || 0);
    if (!response.body) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      onProgress(bytes.length, total || bytes.length);
      return { ok: true, bytes };
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      chunks.push(step.value);
      received += step.value.length;
      onProgress(received, total);
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return { ok: true, bytes };
  } catch {
    return { ok: false, error: "Could not download the file. Check the connection and try again." };
  }
}

function findPiper(dir: string): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findPiper(full);
      if (nested) return nested;
    } else if (entry.name === "piper" || entry.name === "piper.exe") {
      return full;
    }
  }
  return null;
}
