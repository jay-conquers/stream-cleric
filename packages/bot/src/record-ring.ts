import { redactDeep } from "../../../src/shared/redact.ts";

/** A row of a record ring. Every row carries the time it happened. */
export interface RecordRow {
  t: number;
}

/** Reads the rows a record file holds, already trimmed to the ring's cap. */
export type RecordSource<T> = () => T[];
/** Saves what a ring holds. The bot store's write path: queued, private, and never synchronous. */
export type RecordSink = (rows: readonly unknown[]) => Promise<void>;

/**
 * A stored state value (a row's `before` or `after`): an object, an array
 * of rows, or null. A bare string or number, or a missing field, is not one,
 * and comes back undefined so the caller leaves the field out.
 */
export function plainState(value: unknown): Record<string, unknown> | unknown[] | null | undefined {
  if (value === null) return null;
  if (Array.isArray(value)) return value as unknown[];
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

/**
 * A record that survives a restart: a ring of rows, oldest first, with a
 * fixed cap.
 *
 * A row enters through redactDeep, so the copy the ring keeps is already
 * redacted and the file holds exactly these rows. A value that needs more
 * than redactDeep (a webhook path, see redactUrlShape) is shaped before it
 * is handed here.
 *
 * Rows pushed in one turn share one save, and a save goes through the bot
 * store's write path. That path queues the write instead of running it on
 * this thread, and a write still queued is replaced by a newer one, so a
 * burst of rows costs about one write.
 *
 * Saving never throws to the caller. A failure is reported once, and then
 * only after a save has succeeded in between, and the next row tries again.
 */
export class RecordRing<T extends RecordRow> {
  private readonly rows: T[];
  private saveQueued = false;
  private failing = false;

  constructor(
    private readonly cap: number,
    source: RecordSource<T>,
    private readonly sink: RecordSink,
    private readonly onError: (err: unknown) => void,
    /** The scrub a row gets before the ring keeps it. The change record adds the value-shaped prose scrub (#816). */
    private readonly scrub: (value: unknown) => unknown = redactDeep,
  ) {
    this.rows = source().slice(-cap);
  }

  /** Add a row. The oldest row goes when the ring is over its cap. */
  push(row: T): void {
    this.rows.push(this.scrub(row) as T);
    const over = this.rows.length - this.cap;
    if (over > 0) this.rows.splice(0, over);
    if (this.saveQueued) return;
    this.saveQueued = true;
    queueMicrotask(() => {
      this.saveQueued = false;
      void this.save();
    });
  }

  /** The whole ring, oldest first, as a copy a caller cannot change what is saved. */
  entries(): T[] {
    return structuredClone(this.rows);
  }

  /** The last `count` rows, oldest first, each reduced by `view`. */
  tail<R>(count: number, view: (row: T) => R): R[] {
    return this.rows.slice(-count).map(view);
  }

  /**
   * Save what the ring holds now. Safe to call at any time; the service calls
   * it when it stops, so rows pushed just before are not left unsaved.
   */
  async save(): Promise<void> {
    try {
      await this.sink(this.rows);
      this.failing = false;
    } catch (err) {
      if (this.failing) return;
      this.failing = true;
      this.onError(err);
    }
  }
}
