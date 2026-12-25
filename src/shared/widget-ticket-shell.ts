/**
 * The layout shell's widget-ticket holder (SA-2/SA-3). Pure state and
 * functions; `src/overlay/layout.ts` owns the DOM and socket wiring. The
 * tickets live in this holder's closure, which the shell keeps in its own
 * scope — they are never placed on a shared object a package's JavaScript can
 * reach (design §6).
 */

export interface HeldWidgetTicket {
  ticket: string;
  exp: number;
  /** The per-instance document credential the shell puts in the iframe URL. */
  doc?: string;
}

export interface WidgetTicketEntry {
  instanceId: string;
  ticket: string;
  exp?: number;
  doc?: string;
}

export type StampResult = { kind: "frame"; text: string } | { kind: "queued" } | { kind: "dropped" };

/** Per-instance cap on queued (unstamped) frames — the shell's socket-down queue discipline (32). */
const PENDING_CAP = 32;

export interface WidgetTicketHold {
  /** Replace held tickets from a `widget-tickets` frame; returns instance ids that had queued frames. */
  hold(list: readonly WidgetTicketEntry[]): string[];
  /** Stamp a message with the instance's ticket, or queue it while none is held (or drop it at the cap). */
  stamp(instanceId: string, message: unknown, refresh?: boolean): StampResult;
  /** A copy of the held ticket for an instance, or undefined. */
  current(instanceId: string): HeldWidgetTicket | undefined;
  /** The held document credential for an instance, or undefined. */
  document(instanceId: string): string | undefined;
  /** Take and clear the queued (unstamped) messages for an instance. */
  drain(instanceId: string): unknown[];
  /** Drop the held ticket and queued messages for an instance (widget removed). */
  forget(instanceId: string): void;
  /**
   * Drop all held tickets, document credentials, and queued frames. A new
   * socket connection must never stamp a previous connection's tickets
   * (SA-2 audit F4's remainder).
   */
  clear(): void;
}

export function createWidgetTicketHold(): WidgetTicketHold {
  const tickets = new Map<string, HeldWidgetTicket>();
  const pending = new Map<string, unknown[]>();

  function hold(list: readonly WidgetTicketEntry[]): string[] {
    const flushed: string[] = [];
    for (const entry of list) {
      if (!entry || typeof entry.instanceId !== "string" || typeof entry.ticket !== "string") continue;
      const previous = tickets.get(entry.instanceId);
      const next: HeldWidgetTicket = {
        ticket: entry.ticket,
        exp: typeof entry.exp === "number" ? entry.exp : 0,
      };
      const doc = typeof entry.doc === "string" ? entry.doc : previous?.doc;
      if (doc !== undefined) next.doc = doc;
      tickets.set(entry.instanceId, next);
      if (pending.has(entry.instanceId)) flushed.push(entry.instanceId);
    }
    return flushed;
  }

  function stamp(instanceId: string, message: unknown, refresh = false): StampResult {
    const held = tickets.get(instanceId);
    if (!held) {
      const queue = pending.get(instanceId) ?? [];
      if (queue.length >= PENDING_CAP) return { kind: "dropped" };
      queue.push(message);
      pending.set(instanceId, queue);
      return { kind: "queued" };
    }
    const frame: Record<string, unknown> = { type: "widget-up", id: instanceId, message, inst: instanceId, ticket: held.ticket };
    if (refresh) frame.refresh = true;
    let text = "";
    try {
      text = JSON.stringify(frame);
    } catch {
      return { kind: "queued" };
    }
    return { kind: "frame", text };
  }

  function current(instanceId: string): HeldWidgetTicket | undefined {
    const held = tickets.get(instanceId);
    return held ? { ...held } : undefined;
  }

  function document(instanceId: string): string | undefined {
    return tickets.get(instanceId)?.doc;
  }

  function drain(instanceId: string): unknown[] {
    const queue = pending.get(instanceId) ?? [];
    pending.delete(instanceId);
    return queue;
  }

  function forget(instanceId: string): void {
    tickets.delete(instanceId);
    pending.delete(instanceId);
  }

  function clear(): void {
    tickets.clear();
    pending.clear();
  }

  return { hold, stamp, current, document, drain, forget, clear };
}

/** Milliseconds until a ticket should be refreshed (exp − 60 s), floored to 1 s. */
export function refreshDelayMs(exp: number, now: number): number {
  const delay = (exp - 60) * 1000 - now;
  return delay < 1000 ? 1000 : delay;
}
