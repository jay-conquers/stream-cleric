import fs from "node:fs";
import path from "node:path";
import { tempDir as makeTemp } from "./helpers/tmp";
import { afterEach, describe, expect, it } from "vitest";
import {
  blockReplaceUntil,
  enqueueDurableTransform,
  enqueueDurableWrite,
  flushDurableWrites,
  setDurablePerformer,
  writeAtomically,
  writeExclusively,
  type DiskOps,
  type FileOpener,
} from "../src/shared/durable-write";
import { writePrivateJson } from "../src/shared/private-file";
import { bindQuitFlush, type QuitApp } from "../src/main/quit-saves";
import { expectPrivateMode } from "./expect-mode";

afterEach(() => {
  setDurablePerformer(null);
});

const tempDir = () => makeTemp("cleric-durable-");

function recordingOps(options?: { failSync?: boolean; shortWrite?: boolean; exists?: boolean; renameErrors?: string[] }): { ops: DiskOps; calls: string[] } {
  const calls: string[] = [];
  let created = false;
  let renames = 0;
  const handle: FileOpener = {
    write: async (data, offset = 0) => {
      calls.push("write");
      if (options?.shortWrite) return { bytesWritten: Math.min(1, data.length - offset) };
      return { bytesWritten: data.length - offset };
    },
    sync: async () => {
      calls.push("sync");
      if (options?.failSync) throw new Error("disk stalled");
    },
    close: async () => {
      calls.push("close");
    },
  };
  const ops: DiskOps = {
    mkdir: async () => {
      calls.push("mkdir");
    },
    open: async (_file, flags) => {
      calls.push(`open:${flags}`);
      if (flags === "wx" && (options?.exists || created)) {
        const error = new Error("exists") as NodeJS.ErrnoException;
        error.code = "EEXIST";
        throw error;
      }
      created = true;
      return handle;
    },
    chmod: async () => {
      calls.push("chmod");
    },
    rename: async () => {
      const code = options?.renameErrors?.[renames];
      renames += 1;
      calls.push("rename");
      if (code) {
        const error = new Error(`rename failed: ${code}`) as NodeJS.ErrnoException;
        error.code = code;
        throw error;
      }
    },
  };
  return { ops, calls };
}

describe("durable saves", () => {
  it("writes the newest queued save after the one already in flight, and drops the one in between", async () => {
    const seen: string[] = [];
    const settled: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    setDurablePerformer(async (request) => {
      started += 1;
      if (started === 1) await gate;
      seen.push(request.data.toString("utf8"));
    });
    const file = path.join(tempDir(), "settings.json");
    const first = enqueueDurableWrite(file, Buffer.from("A")).then(() => settled.push("A"));
    for (let i = 0; i < 5 && started === 0; i += 1) await Promise.resolve();
    expect(started).toBe(1);
    const second = enqueueDurableWrite(file, Buffer.from("B")).then(() => settled.push("B"));
    const third = enqueueDurableWrite(file, Buffer.from("C")).then(() => settled.push("C"));
    release();
    await Promise.all([first, second, third]);
    expect(seen).toEqual(["A", "C"]);
    expect(settled).toEqual(["A", "B", "C"]);
  });

  it("a transform job is never superseded by a later write, and resolves after its own bytes land", async () => {
    const dir = tempDir();
    const file = path.join(dir, "review.json");
    fs.writeFileSync(file, "seed");

    const seen: string[] = [];
    const landed: string[] = [];
    let started: () => void = () => undefined;
    const startedSignal = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setDurablePerformer(async (request) => {
      seen.push(request.data.toString("utf8"));
      if (seen.length === 1) {
        // Park the transform's write in flight.
        started();
        await gate;
      }
      await writeAtomically(request.file, request.data);
      landed.push(request.data.toString("utf8"));
    });

    const transformDone = enqueueDurableTransform(file, (current) => Buffer.from(`transform:${current?.toString("utf8") ?? "null"}`))
      .then(() => landed.push("transform-waiter"));
    await startedSignal;

    // A later normal write must not supersede the in-flight transform.
    const writeDone = enqueueDurableWrite(file, Buffer.from("later-write")).then(() => landed.push("write-waiter"));

    release();
    await Promise.all([transformDone, writeDone]);

    // Both jobs executed, in order — the transform was not dropped.
    expect(seen).toEqual(["transform:seed", "later-write"]);
    // The transform waiter resolved only after its own bytes landed, before the later write.
    expect(landed).toEqual(["transform:seed", "transform-waiter", "later-write", "write-waiter"]);
  });

  it("a normal write enqueued while a transform is still queued does not coalesce into it", async () => {
    const dir = tempDir();
    const file = path.join(dir, "review.json");
    fs.writeFileSync(file, "seed");

    const seen: string[] = [];
    const landed: string[] = [];
    let startedA: () => void = () => undefined;
    const startedASignal = new Promise<void>((resolve) => {
      startedA = resolve;
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setDurablePerformer(async (request) => {
      seen.push(request.data.toString("utf8"));
      if (seen.length === 1) {
        // Park the first normal write in flight.
        startedA();
        await gate;
      }
      await writeAtomically(request.file, request.data);
      landed.push(request.data.toString("utf8"));
    });

    // Write A goes in flight; the transform and write S queue behind it.
    const aDone = enqueueDurableWrite(file, Buffer.from("A")).then(() => landed.push("A-waiter"));
    await startedASignal;

    const transformDone = enqueueDurableTransform(file, (current) => Buffer.from(`transform:${current?.toString("utf8") ?? "null"}`))
      .then(() => landed.push("transform-waiter"));
    // Enqueued while the transform is still QUEUED (A is in flight): S must not
    // coalesce into the transform — both writes land, in order.
    const writeDone = enqueueDurableWrite(file, Buffer.from("S")).then(() => landed.push("S-waiter"));

    release();
    await Promise.all([aDone, transformDone, writeDone]);

    // Three separate jobs, in order: A, the transform (reading A's bytes), then S.
    expect(seen).toEqual(["A", "transform:A", "S"]);
    // Each waiter resolved only after its own bytes landed.
    expect(landed).toEqual(["A", "A-waiter", "transform:A", "transform-waiter", "S", "S-waiter"]);
  });

  it("fsyncs a temp file before renaming it, and leaves the previous file when fsync fails", async () => {
    const stalled = recordingOps({ failSync: true });
    await expect(writeAtomically("/settings.json", Buffer.from("{}\n"), stalled.ops)).rejects.toThrow(/disk stalled/);
    expect(stalled.calls).toEqual(["mkdir", "open:w", "write", "sync", "close"]);

    const ok = recordingOps();
    await writeAtomically("/settings.json", Buffer.from("{}\n"), ok.ops);
    expect(ok.calls).toEqual(["mkdir", "open:w", "write", "sync", "close", "chmod", "rename", "chmod"]);

    const parts = recordingOps({ shortWrite: true });
    await writeAtomically("/settings.json", Buffer.from("abc"), parts.ops);
    expect(parts.calls.filter((call) => call === "write")).toHaveLength(3);

    const dir = tempDir();
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, "previous\n");
    const disk = recordingOps({ failSync: true });
    await expect(writeAtomically(file, Buffer.from("next\n"), disk.ops)).rejects.toThrow(/disk stalled/);
    expect(disk.calls).not.toContain("rename");
    expect(fs.readFileSync(file, "utf8")).toBe("previous\n");
  });

  it("keeps private json as pretty text with a trailing newline and mode 0600", async () => {
    const dir = tempDir();
    const file = path.join(dir, "settings.json");
    await writePrivateJson(file, { twitchChannel: "examplechannel" });
    expect(fs.readFileSync(file, "utf8")).toBe(`${JSON.stringify({ twitchChannel: "examplechannel" }, null, 2)}\n`);
    expectPrivateMode(file, 0o600);
    expectPrivateMode(dir, 0o700);
    expect(fs.readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("does not coalesce an exclusive create, and a second create fails with EEXIST", async () => {
    const dir = tempDir();
    const file = path.join(dir, "settings.json.bak");
    await writeExclusively(file, Buffer.from("one"));
    await expect(writeExclusively(file, Buffer.from("two"))).rejects.toMatchObject({ code: "EEXIST" });
    expect(fs.readFileSync(file, "utf8")).toBe("one");

    const seen: string[] = [];
    setDurablePerformer(async (request) => {
      seen.push(request.data.toString("utf8"));
    });
    const target = path.join(dir, "copy.bak");
    await Promise.all([
      enqueueDurableWrite(target, Buffer.from("A"), { exclusive: true, coalesce: false }),
      enqueueDurableWrite(target, Buffer.from("B"), { exclusive: true, coalesce: false }),
    ]);
    expect(seen).toEqual(["A", "B"]);
  });

  it("waits to replace a file until its backup has landed, and skips the replace when the backup fails", async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setDurablePerformer(async (request) => {
      if (request.exclusive) await gate;
      order.push(request.exclusive ? "backup" : "replace");
    });
    const dir = tempDir();
    const file = path.join(dir, "settings.json");
    const backup = enqueueDurableWrite(`${file}.bak`, Buffer.from("old"), { exclusive: true });
    blockReplaceUntil(file, backup);
    let replaced = false;
    const pending = enqueueDurableWrite(file, Buffer.from("new")).then(() => {
      replaced = true;
    });
    await Promise.resolve();
    expect(replaced).toBe(false);
    expect(order).toEqual([]);
    release();
    await Promise.all([backup, pending]);
    expect(order).toEqual(["backup", "replace"]);

    setDurablePerformer(async (request) => {
      if (request.exclusive) throw new Error("could not make a copy");
      order.push("replaced-anyway");
    });
    const next = path.join(dir, "tokens.json");
    const failed = enqueueDurableWrite(`${next}.bak`, Buffer.from("broken"), { exclusive: true });
    blockReplaceUntil(next, failed);
    const replace = enqueueDurableWrite(next, Buffer.from("fresh"));
    await expect(failed).rejects.toThrow(/could not make a copy/);
    await expect(replace).rejects.toThrow(/could not make a copy/);
    expect(order).not.toContain("replaced-anyway");
  });

  it("flush waits for a save, reports its error, and still finishes the other file", async () => {
    const dir = tempDir();
    const good = path.join(dir, "good.json");
    const bad = path.join(dir, "bad.json");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setDurablePerformer(async (request) => {
      await gate;
      if (request.file.endsWith("bad.json")) throw new Error("disk stalled");
      await writeAtomically(request.file, request.data);
    });
    const goodSave = enqueueDurableWrite(good, Buffer.from("ok\n"));
    const badSave = enqueueDurableWrite(bad, Buffer.from("no\n"));
    const badResult = badSave.then(
      () => null,
      (err: unknown) => err,
    );
    let flushed = false;
    const flushing = flushDurableWrites().then(
      () => {
        flushed = true;
      },
      (err: unknown) => err,
    );
    await Promise.resolve();
    expect(flushed).toBe(false);
    expect(fs.existsSync(good)).toBe(false);
    release();
    const failure = await flushing;
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/disk stalled/);
    await expect(badResult).resolves.toBeInstanceOf(Error);
    await goodSave;
    expect(fs.readFileSync(good, "utf8")).toBe("ok\n");
  });

  it("holds quit until pending saves finish, and a second quit during that wait does not start another flush", async () => {
    const dir = tempDir();
    const file = path.join(dir, "settings.json");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setDurablePerformer(async (request) => {
      await gate;
      await writeAtomically(request.file, request.data);
    });
    const pending = enqueueDurableWrite(file, Buffer.from("saved\n"));
    const listeners: Array<(event: { preventDefault(): void }) => void> = [];
    let prevented = 0;
    let quitCount = 0;
    let drains = 0;
    let exits = 0;
    const app: QuitApp = {
      on(_event, listener) {
        listeners.push(listener);
      },
      quit() {
        quitCount += 1;
        const event = {
          preventDefault() {
            prevented += 1;
          },
        };
        for (const listener of listeners) listener(event);
      },
      exit() {
        exits += 1;
      },
    };
    bindQuitFlush(app, async () => {
      drains += 1;
      await flushDurableWrites();
    });
    app.quit();
    app.quit();
    expect(quitCount).toBe(2);
    expect(prevented).toBe(2);
    expect(drains).toBe(1);
    expect(fs.existsSync(file)).toBe(false);
    release();
    await pending;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(quitCount).toBe(3);
    expect(prevented).toBe(2);
    expect(drains).toBe(1);
    expect(exits).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe("saved\n");
  });
});

describe("the atomic rename retry", () => {
  it("retries a rename that fails once with ENOENT, and the save lands with the final chmod", async () => {
    const { ops, calls } = recordingOps({ renameErrors: ["ENOENT"] });
    await expect(writeAtomically("/settings.json", Buffer.from("{}\n"), ops)).resolves.toBeUndefined();
    expect(calls).toEqual(["mkdir", "open:w", "write", "sync", "close", "chmod", "rename", "rename", "chmod"]);
  });

  it("retries a rename that fails twice with EPERM, then finishes", async () => {
    const { ops, calls } = recordingOps({ renameErrors: ["EPERM", "EPERM"] });
    await expect(writeAtomically("/settings.json", Buffer.from("{}\n"), ops)).resolves.toBeUndefined();
    expect(calls.filter((call) => call === "rename")).toHaveLength(3);
    expect(calls.at(-1)).toBe("chmod");
  });

  it("gives up after three retries when the rename always fails with ENOENT, and reports that error", async () => {
    const { ops, calls } = recordingOps({ renameErrors: Array.from({ length: 10 }, () => "ENOENT") });
    await expect(writeAtomically("/settings.json", Buffer.from("{}\n"), ops)).rejects.toMatchObject({ code: "ENOENT" });
    // Four attempts total: the first, then the three bounded retries.
    expect(calls.filter((call) => call === "rename")).toHaveLength(4);
  });

  it("does not retry a rename that fails with a non-transient code", async () => {
    const { ops, calls } = recordingOps({ renameErrors: ["EINVAL"] });
    await expect(writeAtomically("/settings.json", Buffer.from("{}\n"), ops)).rejects.toMatchObject({ code: "EINVAL" });
    expect(calls.filter((call) => call === "rename")).toHaveLength(1);
  });
});

describe("concurrent atomic writes to one target", () => {
  /**
   * A virtual file set where `chmod` throws ENOENT for an unknown path (as the
   * real `fs.promises.chmod` does) and `rename` moves bytes between paths. The
   * first `chmod` parks until released, so two `writeAtomically` calls for the
   * SAME target interleave deterministically: writer A pauses after close,
   * writer B runs to completion (its rename removes B's temp), then A resumes.
   */
  function virtualDisk(): {
    ops: DiskOps;
    files: Map<string, Buffer>;
    pauseA: Promise<void>;
    releaseA: () => void;
  } {
    const files = new Map<string, Buffer>();
    let chmods = 0;
    let releaseA: () => void = () => undefined;
    let signalPaused: () => void = () => undefined;
    const pauseA = new Promise<void>((resolve) => {
      signalPaused = resolve;
    });
    const releaseGate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const ops: DiskOps = {
      mkdir: async () => undefined,
      open: async (file, _flags) => {
        // "w" truncates, exactly like the real open.
        files.set(file, Buffer.alloc(0));
        return {
          write: async (data, offset = 0) => {
            const current = files.get(file) ?? Buffer.alloc(0);
            const end = offset + data.length;
            const next = Buffer.alloc(Math.max(current.length, end));
            current.copy(next);
            data.copy(next, offset);
            files.set(file, next);
            return { bytesWritten: data.length };
          },
          sync: async () => undefined,
          close: async () => undefined,
        };
      },
      chmod: async (file) => {
        chmods += 1;
        if (chmods === 1) {
          signalPaused();
          await releaseGate;
        }
        if (!files.has(file)) {
          const error = new Error("no such file") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
      },
      rename: async (from, to) => {
        const content = files.get(from);
        if (content === undefined) {
          const error = new Error("no such file") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        files.set(to, content);
        files.delete(from);
      },
    };
    return { ops, files, pauseA, releaseA };
  }

  it("gives each writer its own temp so one cannot remove the other's mid-write", async () => {
    const target = "/settings.json";
    const payloadA = Buffer.from("writer-a-complete-payload");
    const payloadB = Buffer.from("writer-b-complete-payload");
    const disk = virtualDisk();

    const a = writeAtomically(target, payloadA, disk.ops);
    await disk.pauseA; // A has written, fsynced, closed, and is parked at chmod.
    const b = writeAtomically(target, payloadB, disk.ops);
    await b; // B runs to completion; its rename removes B's temp path.
    disk.releaseA(); // A resumes its chmod.
    await a; // Pre-fix this rejects ENOENT (B's rename removed A's shared temp).

    // The final file is exactly one writer's complete payload — never a
    // truncated or interleaved mix. A renames last, so A wins deterministically.
    expect(disk.files.get(target)?.toString("utf8")).toBe(payloadA.toString("utf8"));
  });
});
