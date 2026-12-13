/**
 * Decides whether a crashed renderer may be reloaded. A renderer that
 * crashes on load would otherwise be reloaded forever at full CPU. This
 * breaker allows a few quick reloads, then stops; a long quiet stretch
 * clears the count, so a crash next week starts fresh. Pure logic with an
 * injectable clock — the window wiring lives in index.ts.
 */

export interface CrashBreakerOptions {
  /** Reloads allowed inside the rolling window before the breaker trips. */
  maxReloads?: number;
  /** The rolling window the reloads are counted in. */
  windowMs?: number;
  /** Quiet time after the last crash that clears the count, tripped or not. */
  resetMs?: number;
  now?: () => number;
}

const DEFAULT_MAX_RELOADS = 3;
const DEFAULT_WINDOW_MS = 2 * 60_000;
const DEFAULT_RESET_MS = 5 * 60_000;

export class RendererCrashBreaker {
  private reloads: number[] = [];
  private lastCrashAt: number | null = null;
  private tripped = false;
  private readonly maxReloads: number;
  private readonly windowMs: number;
  private readonly resetMs: number;
  private readonly now: () => number;

  constructor(options: CrashBreakerOptions = {}) {
    this.maxReloads = options.maxReloads ?? DEFAULT_MAX_RELOADS;
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.resetMs = options.resetMs ?? DEFAULT_RESET_MS;
    this.now = options.now ?? Date.now;
  }

  /** True once the breaker has stopped reloading, until the quiet reset. */
  get stopped(): boolean {
    return this.tripped;
  }

  /**
   * Record one crash. Returns true when the window may reload, and false
   * when the breaker has tripped and the window must be left as it is.
   */
  recordCrash(): boolean {
    const at = this.now();
    if (this.lastCrashAt !== null && at - this.lastCrashAt >= this.resetMs) {
      this.reloads = [];
      this.tripped = false;
    }
    this.lastCrashAt = at;
    if (this.tripped) return false;
    this.reloads = this.reloads.filter((stamp) => at - stamp < this.windowMs);
    if (this.reloads.length >= this.maxReloads) {
      this.tripped = true;
      return false;
    }
    this.reloads.push(at);
    return true;
  }
}
