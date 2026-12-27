import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { chmodPrivateAsync } from "./private-mode.ts";
import { sleep } from "./sleep.ts";

/**
 * Settings and config saves must not run on the JavaScript thread.
 * Electron's main process uses that thread for the window, so a synchronous
 * fsync during a disk stall freezes the whole UI.
 *
 * `fs.promises` runs the blocking calls on libuv's thread pool. Saves for one
 * file stay in order. A save that arrives while one is already queued replaces
 * that queued payload, so a burst keeps the latest bytes and cannot overwrite
 * them with an older copy. Exclusive creates (backup copies) are not coalesced.
 */

export interface DurableRequest {
  file: string;
  data: Buffer;
  exclusive: boolean;
}

export type DurablePerformer = (request: DurableRequest) => Promise<void>;

interface Waiter {
  resolve: () => void;
  reject: (err: unknown) => void;
}

interface Job {
  file: string;
  data: Buffer;
  exclusive: boolean;
  /**
   * A run's own directory can be removed (discard) while a write is in flight.
   * When this is set, an ENOENT whose target directory is gone means the owner
   * deleted the run: the write is a no-op, not a failure. An ENOENT for a
   * directory that still exists is still an error. Secret and settings writes
   * leave this off, so their contract does not change.
   */
  missingDirectoryIsBenign: boolean;
  /**
   * A read-modify-write job (#775). At execution time (on the serial lane, so
   * every earlier job for the file has landed) it reads the file's current
   * on-disk bytes, applies the transform, and writes the result. Transform jobs
   * are never coalesced and never superseded. A transform returning `null`
   * skips the write entirely (a no-op): the job's waiters still resolve, but
   * nothing lands on disk.
   */
  transform?: (current: Buffer | null) => Buffer | null;
  waiters: Waiter[];
}

interface Lane {
  inflight: boolean;
  queue: Job[];
}

export interface FileOpener {
  write(data: Buffer, offset?: number): Promise<{ bytesWritten: number }>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** Disk operations behind an atomic or exclusive save. Tests pass a fake. */
export interface DiskOps {
  mkdir(dir: string): Promise<void>;
  open(file: string, flags: string, mode: number): Promise<FileOpener>;
  chmod(file: string, mode: number): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

const lanes = new Map<string, Lane>();
const inflight = new Set<Promise<void>>();
const barriers = new Map<string, Promise<void>>();

/** A rename that fails for a moment must not lose a save whose bytes are already fsynced. */
const RENAME_RETRY_DELAYS_MS = [25, 75, 225];
const RENAME_RETRY_CODES = new Set(["ENOENT", "EPERM", "EACCES", "EBUSY"]);

const nodeOps: DiskOps = {
  async mkdir(dir: string): Promise<void> {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    await chmodPrivateAsync(dir, 0o700);
  },
  async open(file: string, flags: string, mode: number): Promise<FileOpener> {
    const handle = await fs.promises.open(file, flags, mode);
    return {
      write: (data, offset) => handle.write(data, offset),
      sync: () => handle.sync(),
      close: () => handle.close(),
    };
  },
  chmod: (file, mode) => chmodPrivateAsync(file, mode),
  rename: (from, to) => fs.promises.rename(from, to),
};

let performer: DurablePerformer = (request) => performOnDisk(request, nodeOps);

/** A backup copy has to land before the original file is replaced. */
export function blockReplaceUntil(file: string, pending: Promise<void>): void {
  const key = path.resolve(file);
  const prev = barriers.get(key) ?? Promise.resolve();
  const chained = prev.then(() => pending, () => pending);
  barriers.set(key, chained);
  // A rejected backup is observed here. A later replace still awaits `chained` and sees the failure.
  void chained.finally(() => {
    if (barriers.get(key) === chained) barriers.delete(key);
  }).catch(() => undefined);
}

export function waitToReplace(file: string): Promise<void> {
  return barriers.get(path.resolve(file)) ?? Promise.resolve();
}

/**
 * Queue one save. Coalesced saves of the same file share a result: every caller
 * settles when the newest queued bytes have been written, or all of them reject
 * when that write fails.
 */
export function enqueueDurableWrite(
  file: string,
  data: Buffer,
  options?: { exclusive?: boolean; coalesce?: boolean; missingDirectoryIsBenign?: boolean },
): Promise<void> {
  const exclusive = options?.exclusive === true;
  const coalesce = options?.coalesce !== false && !exclusive;
  const missingDirectoryIsBenign = options?.missingDirectoryIsBenign === true;
  const key = path.resolve(file);
  const bytes = Buffer.from(data);
  const lane = lanes.get(key) ?? { inflight: false, queue: [] };
  lanes.set(key, lane);
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject };
    if (coalesce && lane.queue.length > 0) {
      const tail = lane.queue[lane.queue.length - 1];
      if (tail && !tail.exclusive && !tail.transform) {
        // Only coalesce the stricter outcome: one caller that needs the error
        // to surface must not be silenced by another caller's benign flag.
        tail.missingDirectoryIsBenign = tail.missingDirectoryIsBenign && missingDirectoryIsBenign;
        tail.data = bytes;
        tail.waiters.push(waiter);
        return;
      }
    }
    lane.queue.push({ file: key, data: bytes, exclusive, missingDirectoryIsBenign, waiters: [waiter] });
    pump(lane);
  });
}

/**
 * Queue a read-modify-write job (#775). The transform reads the file's current
 * on-disk bytes at execution time — the lane is serial per file, so every
 * earlier job for the file has already landed — applies the transform, and
 * writes the result through the performer. Unlike `enqueueDurableWrite`, a
 * transform job is never coalesced and never superseded, and its waiters
 * resolve only after its own bytes have landed.
 */
export function enqueueDurableTransform(
  file: string,
  transform: (current: Buffer | null) => Buffer | null,
  options?: { missingDirectoryIsBenign?: boolean },
): Promise<void> {
  const missingDirectoryIsBenign = options?.missingDirectoryIsBenign === true;
  const key = path.resolve(file);
  const lane = lanes.get(key) ?? { inflight: false, queue: [] };
  lanes.set(key, lane);
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject };
    // Never coalesce: each transform must observe the file's latest state and
    // apply in order. The data buffer is filled at execution time.
    lane.queue.push({ file: key, data: Buffer.alloc(0), exclusive: false, missingDirectoryIsBenign, transform, waiters: [waiter] });
    pump(lane);
  });
}

export async function flushDurableWrites(): Promise<void> {
  const errors: unknown[] = [];
  for (;;) {
    const batch = [...inflight];
    if (batch.length === 0) {
      const pending = [...lanes.values()].some((lane) => lane.queue.length > 0 || lane.inflight);
      if (!pending) break;
      for (const lane of lanes.values()) pump(lane);
      if (inflight.size === 0) break;
      continue;
    }
    const results = await Promise.allSettled(batch);
    for (const result of results) {
      if (result.status === "rejected") errors.push(result.reason);
    }
  }
  if (errors.length > 0) throw errors[0] instanceof Error ? errors[0] : new Error("Could not finish saving.");
}

/** Test hook. Pass null to restore the real disk writer. */
export function setDurablePerformer(next: DurablePerformer | null): void {
  performer = next ?? ((request) => performOnDisk(request, nodeOps));
}

function pump(lane: Lane): void {
  if (lane.inflight || lane.queue.length === 0) return;
  const job = lane.queue.shift();
  if (!job) return;
  lane.inflight = true;
  const done = execute(lane, job).then(
    () => {
      for (const waiter of job.waiters) waiter.resolve();
    },
    (err: unknown) => {
      if (job.missingDirectoryIsBenign && isMissingDirectory(err, job.file)) {
        // The owner removed the run's directory mid-write: nothing to save and
        // no failure to report. Resolve the lane so a caller's catch (and the
        // test teardown's flush) never sees a rejection for a deleted run.
        for (const waiter of job.waiters) waiter.resolve();
        return;
      }
      for (const waiter of job.waiters) waiter.reject(err);
      throw err;
    },
  );
  inflight.add(done);
  // Waiters and flush observe a failure. These catches keep the internal promises from being reported as well.
  void done.catch(() => undefined);
  void done.finally(() => {
    inflight.delete(done);
    lane.inflight = false;
    if (lane.queue.length === 0 && !lane.inflight) lanes.delete(job.file);
    else pump(lane);
  }).catch(() => undefined);
}

async function execute(lane: Lane, job: Job): Promise<void> {
  if (!job.exclusive) await waitToReplace(job.file);
  if (job.transform) {
    // Read-modify-write: read the file's current bytes (a missing file reads
    // as null), apply the transform, and write the result. Never coalesced or
    // superseded; the waiter resolves only after these bytes land. A transform
    // returning null skips the write (a no-op) and resolves without landing.
    const current = await readCurrentBytes(job.file);
    const data = job.transform(current);
    if (data === null) return;
    await performer({ file: job.file, data, exclusive: job.exclusive });
    return;
  }
  const newer = lane.queue[0];
  if (!job.exclusive && newer && !newer.exclusive && !newer.transform) {
    newer.missingDirectoryIsBenign = newer.missingDirectoryIsBenign && job.missingDirectoryIsBenign;
    newer.waiters.unshift(...job.waiters);
    job.waiters = [];
    return;
  }
  await performer({ file: job.file, data: job.data, exclusive: job.exclusive });
}

/** The file's current on-disk bytes, or null when it does not exist. */
async function readCurrentBytes(file: string): Promise<Buffer | null> {
  try {
    return await fs.promises.readFile(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") return null;
    throw err;
  }
}

/** True only when the failure is ENOENT and the target's directory is gone. */
function isMissingDirectory(err: unknown, file: string): boolean {
  if ((err as NodeJS.ErrnoException | null)?.code !== "ENOENT") return false;
  return !fs.existsSync(path.dirname(file));
}

async function performOnDisk(request: DurableRequest, ops: DiskOps): Promise<void> {
  if (request.exclusive) await writeExclusively(request.file, request.data, ops);
  else await writeAtomically(request.file, request.data, ops);
}

let tmpSequence = 0;

/**
 * A unique temp name per write, not per process. `writeAtomically` is a shared
 * export and its contract must hold under concurrency: two overlapping writes
 * for the same target must never share a temp path, or one writer's rename
 * removes the temp out from under the other and its `chmod` throws ENOENT.
 * The counter plus a random suffix guarantees uniqueness; the `.tmp` extension
 * and the target's directory are unchanged so sweepers and permissions behave
 * exactly as before.
 */
function uniqueTmpName(file: string): string {
  tmpSequence += 1;
  return `${file}.${process.pid}.${tmpSequence}.${randomBytes(6).toString("hex")}.tmp`;
}

/** Temp file, fsync, then rename. A crash before the rename leaves the previous file in place. */
export async function writeAtomically(file: string, data: Buffer, ops: DiskOps = nodeOps): Promise<void> {
  await ops.mkdir(path.dirname(file));
  const tmp = uniqueTmpName(file);
  const handle = await ops.open(tmp, "w", 0o600);
  try {
    await writeAll(handle, data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await ops.chmod(tmp, 0o600);
  await renameWithRetry(ops, tmp, file);
  await ops.chmod(file, 0o600);
}

/**
 * On Windows a filter driver or an indexer can hold the temp file for a moment,
 * and the rename fails even though the save's bytes are already fsynced. Retry
 * only those transient codes, briefly and a bounded number of times, so a fully
 * written save is not lost; any other failure is reported at once.
 */
async function renameWithRetry(ops: DiskOps, from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await ops.rename(from, to);
      return;
    } catch (err) {
      const delay = RENAME_RETRY_DELAYS_MS[attempt];
      const code = (err as NodeJS.ErrnoException).code;
      if (delay === undefined || !code || !RENAME_RETRY_CODES.has(code)) throw err;
      await sleep(delay);
    }
  }
}

/** Create a new file. `wx` fails when the name is already taken. */
export async function writeExclusively(file: string, data: Buffer, ops: DiskOps = nodeOps): Promise<void> {
  const handle = await ops.open(file, "wx", 0o600);
  try {
    await writeAll(handle, data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await ops.chmod(file, 0o600);
}

async function writeAll(handle: FileOpener, data: Buffer): Promise<void> {
  let offset = 0;
  while (offset < data.length) {
    const { bytesWritten } = await handle.write(data, offset);
    if (bytesWritten <= 0) throw new Error("Could not save the file.");
    offset += bytesWritten;
  }
}
