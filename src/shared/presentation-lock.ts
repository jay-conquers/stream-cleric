/**
 * One playback turn at a time.
 * An alert holds the next spoken line. Speech holds the next alert.
 * A spoken line that belongs to the alert in progress does not take the lock.
 */

export type PresentationKind = "speech" | "alert";

interface Waiter {
  resolve: () => void;
}

export class PresentationLock {
  private held: PresentationKind | null = null;
  private readonly queue: Waiter[] = [];

  acquire(kind: PresentationKind): Promise<void> {
    if (this.held === null && this.queue.length === 0) {
      this.held = kind;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push({ resolve: () => {
        this.held = kind;
        resolve();
      } });
    });
  }

  release(): void {
    const next = this.queue.shift();
    if (!next) {
      this.held = null;
      return;
    }
    next.resolve();
  }

  holder(): PresentationKind | null {
    return this.held;
  }
}
