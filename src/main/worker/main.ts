/**
 * The worker node's composition root and entry guard.
 *
 * `createWorker(env)` resolves the node config, asserts the one shared
 * toolchain BEFORE anything can claim, constructs the shared `MediaRunner` and
 * `WhisperHelper` against that toolchain, and returns a `WorkerRunner`. When
 * `JOB_SERVICE_URL` is set it builds the bearer HTTP client; when it is unset
 * (local runs) it builds the empty stub. A bad toolchain throws
 * `WorkerToolchainError` and no claim is ever attempted.
 *
 * This entry is deliberately not wired into the desktop app. The control
 * plane's worker image bundles it in Wave 4.4. It imports no Electron and
 * names no hosting provider.
 */

import { pathToFileURL } from "node:url";
import path from "node:path";
import { MediaRunner } from "../highlights/media";
import { WhisperHelper } from "../highlights/whisper-helper";
import { HttpWorkerJobService, StubWorkerJobService, type WorkerJobService } from "./job-service";
import { WorkerRunner } from "./runner";
import {
  assertWorkerToolchain,
  resolveWorkerToolchain,
  type WorkerToolchain,
  type WorkerToolchainOptions,
} from "./toolchain";

export interface WorkerEnv {
  WORKER_TOOLCHAIN_ROOT?: string;
  WORKER_SCRATCH_ROOT?: string;
  JOB_SERVICE_URL?: string;
  WORKER_API_KEY?: string;
  WORKER_ID?: string;
  WORKER_CLASS?: string;
  WORKER_WHISPER_MODEL?: string;
  [key: string]: string | undefined;
}

export interface WorkerConfig {
  toolchainRoot: string;
  scratchRoot: string;
  jobServiceUrl: string | null;
  apiKey: string | null;
  workerId: string;
  workerClass: string;
}

/** A missing or inconsistent environment value; never a toolchain verdict. */
export class WorkerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerConfigError";
  }
}

/** Test seams only; production calls `createWorker(env)` with no overrides. */
export interface WorkerOverrides {
  jobService?: WorkerJobService;
  media?: MediaRunner;
  whisper?: WhisperHelper;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (message: string) => void;
  toolchainOptions?: WorkerToolchainOptions;
}

export function resolveWorkerConfig(env: WorkerEnv): WorkerConfig {
  const scratchRoot = required(env, "WORKER_SCRATCH_ROOT");
  const workerId = required(env, "WORKER_ID");
  const workerClass = required(env, "WORKER_CLASS");
  const jobServiceUrl = (env.JOB_SERVICE_URL ?? "").trim() || null;
  const apiKey = (env.WORKER_API_KEY ?? "").trim() || null;
  if (jobServiceUrl && !apiKey) {
    throw new WorkerConfigError("WORKER_API_KEY is required when JOB_SERVICE_URL is set.");
  }
  return {
    toolchainRoot: (env.WORKER_TOOLCHAIN_ROOT ?? "").trim(),
    scratchRoot,
    jobServiceUrl,
    apiKey,
    workerId,
    workerClass,
  };
}

function required(env: WorkerEnv, key: string): string {
  const value = (env[key] ?? "").trim();
  if (!value) throw new WorkerConfigError(`${key} is required.`);
  return value;
}

/**
 * Build the worker from the environment. The toolchain assertion runs first;
 * only after it passes are the shared media/whisper instances and the job
 * service constructed.
 */
export function createWorker(env: WorkerEnv, overrides: WorkerOverrides = {}): WorkerRunner {
  const config = resolveWorkerConfig(env);
  const resolved = resolveWorkerToolchain(env, overrides.toolchainOptions);
  const toolchain: WorkerToolchain = assertWorkerToolchain(resolved, overrides.toolchainOptions);
  return runnerFor(config, toolchain, overrides);
}

function runnerFor(config: WorkerConfig, toolchain: WorkerToolchain, overrides: WorkerOverrides): WorkerRunner {
  // One media runner and one whisper helper per node, both pointed at the
  // asserted toolchain. Nothing downstream can provision another.
  const media = overrides.media ?? new MediaRunner({ root: toolchain.ffmpegRoot });
  const whisper = overrides.whisper ?? new WhisperHelper({
    python: () => toolchain.whisperPython,
    downloadRoot: toolchain.whisperRoot,
    log: overrides.log,
  });
  const jobService = overrides.jobService ?? jobServiceFor(config, overrides.fetchImpl);
  return new WorkerRunner({
    jobService,
    toolchain,
    media,
    whisper,
    scratchRoot: config.scratchRoot,
    workerId: config.workerId,
    workerClass: config.workerClass,
    now: overrides.now,
    log: overrides.log,
    fetchImpl: overrides.fetchImpl,
  });
}

function jobServiceFor(config: WorkerConfig, fetchImpl?: typeof fetch): WorkerJobService {
  if (!config.jobServiceUrl) return new StubWorkerJobService([]);
  return new HttpWorkerJobService({
    baseUrl: config.jobServiceUrl,
    apiKey: config.apiKey ?? "",
    fetchImpl,
  });
}

/**
 * Run until SIGTERM/SIGINT. A toolchain/config failure exits before the first
 * claim; the error's name and message are the whole report.
 */
export async function main(env: WorkerEnv = process.env): Promise<void> {
  let runner: WorkerRunner;
  try {
    runner = createWorker(env);
  } catch (err) {
    const name = err instanceof Error ? err.name : "WorkerStartupError";
    const message = err instanceof Error ? err.message : String(err);
    console.error(`worker startup failed [${name}]: ${message}`);
    process.exitCode = 1;
    return;
  }
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    await runner.run(controller.signal);
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}

const invokedDirectly = ((): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(path.resolve(entry)).href;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  void main();
}
