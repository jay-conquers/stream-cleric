/** Lets the same key through at most once per interval. A later success does not need to reset it. */
export function createRepeatGate(intervalMs: number) {
  const seen = new Map<string, number>();
  return {
    allow(key: string, now = Date.now()): boolean {
      const previous = seen.get(key);
      if (previous !== undefined && now - previous < intervalMs) return false;
      seen.set(key, now);
      return true;
    },
  };
}

/** Same YouTube failure should not be written on every one-minute poll. */
export const YOUTUBE_REPEAT_LOG_MS = 15 * 60_000;
