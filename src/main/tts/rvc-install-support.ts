/**
 * Download, process, and hardware helpers for the character-voice engine install.
 *
 * The installer class stays in rvc-runtime.ts. These functions are the same
 * steps it called before that file was split.
 */

import { createHash } from "node:crypto";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chmodPrivate } from "../../shared/private-mode";
import { characterDeviceFamily, describeGpuProbe, type RvcHardware } from "../../shared/rvc-release";

export interface RvcCommand {
  kill(): void;
  done: Promise<number | null>;
}

export function detectRvcHardware(platform: NodeJS.Platform = process.platform, arch: string = process.arch): RvcHardware {
  const facts = describeGpuProbe(queryNvidia(), readKfdNodes());
  return { platform, arch, ...facts };
}

export function spawnRvcCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  hooks: { cwd: string; onStdout: (chunk: string) => void; onStderr: (chunk: string) => void },
): RvcCommand | null {
  let child: ChildProcess;
  try {
    child = spawn(command, args, {
      cwd: hooks.cwd,
      env,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
  child.stdout?.on("data", (chunk: Buffer) => hooks.onStdout(chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => hooks.onStderr(chunk.toString("utf8")));
  const done = new Promise<number | null>((resolve) => {
    child.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "ENOSPC") hooks.onStderr("ENOSPC\n");
    resolve(null);
  });
    child.on("close", (code) => resolve(code));
  });
  return {
    done,
    kill() {
      const pid = child.pid;
      if (pid && process.platform !== "win32") {
        try {
          process.kill(-pid, "SIGKILL");
          return;
        } catch {
          // The process was not a group leader, or it has already exited.
        }
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    },
  };
}

export async function downloadExact(
  url: string,
  dest: string,
  expected: string,
  expectedBytes: number,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  onProgress: (received: number, total: number) => void,
): Promise<{ ok: true } | { ok: false; code: "offline" | "checksum" | "cancel" | "disk" | "size"; message: string }> {
  const partial = `${dest}.partial`;
  await fs.promises.rm(partial, { force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let handle: fs.promises.FileHandle | null = null;
  try {
    const response = await fetchImpl(url, { signal });
    if (!response.ok || !response.body) return { ok: false, code: "offline", message: OFFLINE };
    const total = Number(response.headers.get("content-length") || 0);
    handle = await fs.promises.open(partial, "w", 0o600);
    const hash = createHash("sha256");
    const reader = response.body.getReader();
    let received = 0;
    let oversize = false;
    for (;;) {
      if (signal.aborted) return { ok: false, code: "cancel", message: CANCELLED };
      const step = await reader.read();
      if (step.done) break;
      hash.update(step.value);
      await handle.write(step.value);
      received += step.value.length;
      if (received > expectedBytes) {
        oversize = true;
        break;
      }
      onProgress(received, total);
    }
    if (oversize) {
      await reader.cancel().catch(() => undefined);
      await handle.close();
      handle = null;
      await fs.promises.rm(partial, { force: true });
      return { ok: false, code: "size", message: OVERSIZE };
    }
    await handle.close();
    handle = null;
    chmodPrivate(partial, 0o600);
    if (hash.digest("hex") !== expected) {
      await fs.promises.rm(partial, { force: true });
      return { ok: false, code: "checksum", message: CHECKSUM };
    }
    await fs.promises.rename(partial, dest);
    return { ok: true };
  } catch (err) {
    if (handle) await handle.close().catch(() => undefined);
    await fs.promises.rm(partial, { force: true });
    if (signal.aborted || (err instanceof Error && err.name === "AbortError")) return { ok: false, code: "cancel", message: CANCELLED };
    const code = typeof err === "object" && err && "code" in err ? String(err.code) : "";
    if (code === "ENOSPC") return { ok: false, code: "disk", message: DISK_FULL };
    return { ok: false, code: "offline", message: OFFLINE };
  }
}

export async function replaceDir(staging: string, dest: string): Promise<void> {
  const backup = `${dest}.old`;
  await fs.promises.rm(backup, { recursive: true, force: true });
  if (fs.existsSync(dest)) await fs.promises.rename(dest, backup);
  try {
    await fs.promises.rename(staging, dest);
  } catch (err) {
    if (fs.existsSync(backup) && !fs.existsSync(dest)) await fs.promises.rename(backup, dest).catch(() => undefined);
    throw err;
  }
  await fs.promises.rm(backup, { recursive: true, force: true });
}

export function findProvided(folder: string, dest: string): string | null {
  const base = path.basename(dest);
  const rels = [dest];
  if (dest.startsWith("hubert/")) rels.push(`hubert_base/${base}`);
  if (base === "rmvpe.pt") rels.push("rmvpe/rmvpe.pt");
  rels.push(base);
  const root = path.resolve(folder);
  for (const rel of rels) {
    const full = path.resolve(root, rel);
    const fromRoot = path.relative(root, full);
    if (fromRoot.startsWith("..") || path.isAbsolute(fromRoot)) continue;
    try {
      const stat = fs.lstatSync(full);
      if (!stat.isFile()) continue;
      return full;
    } catch {
      // The next layout is tried.
    }
  }
  return null;
}

export function makeRunnable(bin: string): void {
  let names: string[] = [];
  try {
    names = fs.readdirSync(bin);
  } catch {
    return;
  }
  for (const name of names) {
    const full = path.join(bin, name);
    try {
      if (fs.lstatSync(full).isSymbolicLink()) continue;
      fs.chmodSync(full, 0o755);
    } catch {
      // A file that cannot be marked executable fails the startup check later.
    }
  }
}

export function readyDevice(line: string): string | null {
  try {
    const msg = JSON.parse(line) as { event?: unknown; proto?: unknown; device?: unknown };
    if (msg.event !== "ready" || msg.proto !== 1 || typeof msg.device !== "string") return null;
    return msg.device;
  } catch {
    return null;
  }
}

export function deviceNote(asked: string, reported: string): string {
  const got = characterDeviceFamily(reported);
  if (asked === got) return "";
  if (asked === "cuda") return "NVIDIA was selected, but the engine is running on CPU.";
  if (asked === "rocm") return "AMD was selected, but the engine is running on CPU.";
  if (asked === "mps") return "The Apple GPU was not available, so the engine is running on CPU.";
  return "";
}

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function stagingTmp(staging: string): string {
  const dir = path.join(staging, "tmp");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function commandEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PYTHONNOUSERSITE: "1", PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1", ...extra };
  for (const key of ["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function queryNvidia(): string | null {
  const result = spawnSync("nvidia-smi", ["--query-gpu=compute_cap,name", "--format=csv,noheader"], {
    timeout: 1500,
    windowsHide: true,
    encoding: "utf8",
  });
  if (result.status !== 0 || typeof result.stdout !== "string") return null;
  return result.stdout;
}

function readKfdNodes(): string[] {
  const root = "/sys/class/kfd/kfd/topology/nodes";
  let names: string[] = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const nodes: string[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try {
      nodes.push(fs.readFileSync(path.join(root, name, "properties"), "utf8"));
    } catch {
      // A node without a properties file is ignored.
    }
  }
  return nodes;
}

export const DISK_FULL = "The disk is full. Nothing was installed.";
export const DISK_FULL_COPY = "The disk is full. Nothing was copied.";
const OFFLINE = "Could not download the voice engine. Check the connection and try again. Nothing was installed.";
const CHECKSUM = "The download did not match the pinned checksum. Nothing was installed.";
const OVERSIZE = "The download was larger than its pinned size. Nothing was installed.";
const CANCELLED = "The install was cancelled. Nothing was installed.";

class InstallStop extends Error {
  readonly detail: string;

  constructor(message: string, detail = "") {
    super(message);
    this.name = "InstallStop";
    this.detail = detail;
  }
}

export function fail(message: string, detail = ""): InstallStop {
  return new InstallStop(message, detail);
}

export function diskFullText(stderr: string): boolean {
  return stderr.includes("ENOSPC") || /no space left on device/i.test(stderr);
}

export function existingDir(dir: string): string {
  let probe = dir;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  return probe;
}

export function freeBytesOn(dir: string): number | null {
  try {
    const stat = fs.statfsSync(dir);
    if (!Number.isFinite(stat.bavail) || !Number.isFinite(stat.bsize) || stat.bsize <= 0) return null;
    return stat.bavail * stat.bsize;
  } catch {
    return null;
  }
}

export function stopOf(err: unknown): InstallStop {
  if (err instanceof InstallStop) return err;
  const code = typeof err === "object" && err && "code" in err ? String(err.code) : "";
  const detail = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (code === "ENOSPC") return fail(DISK_FULL, detail);
  return fail("The voice engine could not be installed. Nothing was installed.", detail);
}
