/**
 * One playback turn at a time.
 * An alert holds the next spoken line. Speech holds the next alert.
 * A spoken line that belongs to the alert in progress does not take the lock.
 * A shoutout clip waits until current speech or an alert finishes, then holds
 * the lock so the clip does not start over that audio.
 * A raid clip also waits for a raid alert that was already queued.
 * The wait gives up after CLIP_SPEECH_WAIT_MS so a stalled holder cannot pin the clip.
 */

export type PresentationKind = "speech" | "alert" | "clip";

/** Covers an on-screen alert plus its spoken line. A stuck holder still lets the clip start. */
export const CLIP_SPEECH_WAIT_MS = 90_000;

export type ClipWait = "clear" | "timeout" | "cancelled";

interface Waiter {
  resolve: () => void;
}

interface RaidTurn {
  id: number;
}

interface ClipWaiter {
  attempt: () => void;
  cancel: () => void;
}

export class PresentationLock {
  private held: PresentationKind | null = null;
  private readonly queue: Waiter[] = [];
  private nextRaid = 0;
  private raidTurns: RaidTurn[] = [];
  private clipWaiters: ClipWaiter[] = [];

  acquire(kind: PresentationKind): Promise<void> {
    if (this.held === null && this.queue.length === 0) {
      this.held = kind;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push({
        resolve: () => {
          this.held = kind;
          resolve();
        },
      });
    });
  }

  release(): void {
    const next = this.queue.shift();
    if (!next) {
      this.held = null;
      this.wakeClips();
      return;
    }
    next.resolve();
    this.wakeClips();
  }

  holder(): PresentationKind | null {
    return this.held;
  }

  /**
   * A raid alert has been accepted, including one still inside its delay.
   * Call the returned function when that alert and its spoken line finish or fail.
   */
  reserveRaid(): () => void {
    const turn: RaidTurn = { id: ++this.nextRaid };
    this.raidTurns.push(turn);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.raidTurns = this.raidTurns.filter((item) => item.id !== turn.id);
      this.wakeClips();
    };
  }

  /**
   * Hold the lock for a shoutout clip once the stage is quiet.
   * A raid clip waits for raid alerts reserved before this call.
   * "timeout" and "cancelled" do not hold the lock, so the clip can still play.
   */
  waitForClip(options: { raid: boolean; timeoutMs?: number }): Promise<ClipWait> {
    const timeoutMs = clipWaitMs(options.timeoutMs);
    const ahead = options.raid ? new Set(this.raidTurns.map((turn) => turn.id)) : new Set<number>();
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter: ClipWaiter = {
        attempt: () => {
          if (settled) return;
          if (this.raidStillAhead(ahead)) return;
          if (this.held !== null || this.queue.length > 0) return;
          this.held = "clip";
          settle("clear");
        },
        cancel: () => settle("cancelled"),
      };
      const settle = (result: ClipWait): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        this.clipWaiters = this.clipWaiters.filter((item) => item !== waiter);
        resolve(result);
      };
      timer = setTimeout(() => settle("timeout"), timeoutMs);
      timer.unref?.();
      this.clipWaiters.push(waiter);
      waiter.attempt();
    });
  }

  /** Drop clip waits that have not taken the lock. A wait that already holds it stays held. */
  cancelClipWaits(): void {
    const waiting = this.clipWaiters.splice(0);
    for (const waiter of waiting) waiter.cancel();
  }

  private raidStillAhead(ahead: ReadonlySet<number>): boolean {
    if (ahead.size === 0) return false;
    return this.raidTurns.some((turn) => ahead.has(turn.id));
  }

  private wakeClips(): void {
    const waiting = this.clipWaiters.slice();
    for (const waiter of waiting) waiter.attempt();
  }
}

function clipWaitMs(value: number | undefined): number {
  if (value == null) return CLIP_SPEECH_WAIT_MS;
  if (!Number.isFinite(value)) return CLIP_SPEECH_WAIT_MS;
  return Math.max(0, value);
}
