/**
 * The setup-time model fetch: the only network path in the highlights feature.
 *
 * It runs the whisper helper script in its `--fetch-model <model>` mode on the
 * provisioned interpreter, with the helper environment but offline cleared
 * (`fetchHelperEnv`). Job-time code never reaches this module: the runner only
 * asserts the model is present, and the transcribe path is local-only.
 *
 * Coarse progress only: the script prints one `progress` line before the load
 * and one `done` line after. A failure is the script's exit code plus one
 * stderr line, turned into a plain sentence that never carries a path.
 */

import { spawn, type ChildProcess } from "node:child_process";
import type { WhisperModelName } from "../../shared/whisper-release";
import { fetchHelperEnv, whisperHelperScript } from "./whisper-helper";

/** A model download can be slow on a home connection; this is a stall guard, not a deadline. */
export const WHISPER_FETCH_TIMEOUT_MS = 30 * 60 * 1000;

export interface WhisperModelFetchRequest {
  /** The provisioned interpreter (`ensureInstalled` returned it). */
  python: string;
  model: WhisperModelName;
  /** The Hugging Face cache root the job-time helper reads. */
  downloadRoot: string;
  /** The stored token, when there is one. Empty means anonymous. */
  token?: string;
  /** Coarse progress for the setup row. Never carries the token. */
  onProgress?: (message: string) => void;
  /** The helper script, for tests. Defaults to the packaged checkout script. */
  script?: string;
  /** Process opener, for tests. Defaults to `node:child_process` spawn. */
  spawnImpl?: WhisperFetchSpawn;
  timeoutMs?: number;
}

export type WhisperFetchSpawn = (command: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess | null;

export type WhisperModelFetchResult = { ok: true } | { ok: false; message: string };

const FAILED = "The transcription model could not be downloaded. Check the connection and try again.";
const TIMED_OUT = "The transcription model download took too long. Check the connection and try again.";

export function fetchModelArgs(input: { script: string; model: WhisperModelName; downloadRoot: string }): string[] {
  return [input.script, "--fetch-model", input.model, "--download-root", input.downloadRoot, "--parent-pid", String(process.pid)];
}

/** Last useful stderr line, path-free, for the setup row's failure sentence. */
export function fetchFailureLine(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/\s+/g, " ")
        .replace(/[\\/]/g, " "),
    )
    .filter((line) => line.length > 0);
  const last = lines[lines.length - 1] ?? "";
  if (!last) return FAILED;
  return `${FAILED} (${last.slice(0, 180)})`;
}

/**
 * Download `model` into `downloadRoot` through the helper script. Resolves
 * `{ ok: true }` only when the script printed its `done` line and exited 0;
 * every other outcome is a plain-language failure.
 */
export function fetchWhisperModel(input: WhisperModelFetchRequest): Promise<WhisperModelFetchResult> {
  const script = input.script ?? whisperHelperScript();
  const open = input.spawnImpl ?? defaultSpawn;
  const args = fetchModelArgs({ script, model: input.model, downloadRoot: input.downloadRoot });
  let child: ChildProcess | null = null;
  try {
    child = open(input.python, args, fetchHelperEnv(input.token));
  } catch {
    return Promise.resolve({ ok: false, message: FAILED });
  }
  if (!child) return Promise.resolve({ ok: false, message: FAILED });

  return new Promise<WhisperModelFetchResult>((resolve) => {
    let settled = false;
    let done = false;
    let buffer = "";
    let stderr = "";
    let timer: ReturnType<typeof setTimeout> | null = null;
    const settle = (result: WhisperModelFetchResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    const stop = () => {
      try {
        child?.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    };
    timer = setTimeout(() => {
      stop();
      settle({ ok: false, message: TIMED_OUT });
    }, Math.max(1, input.timeoutMs ?? WHISPER_FETCH_TIMEOUT_MS));
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer | string) => {
      buffer += chunk.toString();
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "").trim();
        buffer = buffer.slice(index + 1);
        if (line) {
          const event = eventOf(line);
          if (event === "progress") input.onProgress?.("Downloading the transcription model…");
          else if (event === "done") done = true;
        }
        index = buffer.indexOf("\n");
      }
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-4096);
    });
    child.once("error", () => {
      stop();
      settle({ ok: false, message: FAILED });
    });
    child.once("close", (code: number | null) => {
      if (code === 0 && done) settle({ ok: true });
      else settle({ ok: false, message: withoutToken(fetchFailureLine(stderr), input.token) });
    });
  });
}

/** The token is a secret: an error line that echoed it is not shown to the window with it. */
function withoutToken(message: string, token: string | undefined): string {
  const trimmed = (token ?? "").trim();
  return trimmed ? message.split(trimmed).join("[redacted]") : message;
}

/** The event name of one protocol line, or empty when it is not a JSON object with one. */
function eventOf(line: string): string {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
    const event = (parsed as { event?: unknown }).event;
    return typeof event === "string" ? event : "";
  } catch {
    return "";
  }
}

function defaultSpawn(command: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess | null {
  return spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env });
}
