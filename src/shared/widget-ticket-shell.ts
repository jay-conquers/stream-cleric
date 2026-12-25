/**
 * The layout shell's widget-ticket holder (SA-2). Pure state and functions;
 * `src/overlay/layout.ts` owns the DOM and socket wiring. The ticket lives in
 * this holder's closure, which the shell keeps in its own scope — it is never
 * placed on a shared object a package's JavaScript can reach (design §6).
 */

export interface HeldWidgetTicket {
  ticket: string;
  exp: number;
}

export interface WidgetTicketEntry {
  instanceId: string;
  ticket: string;
  exp?: number;
}

export type StampResult = { kind: "frame"; text: string } | { kind: "queued" };

export interface WidgetTicketHold {
  /** Replace held tickets from a `widget-tickets` frame; returns instance ids that had queued frames. */
  hold(list: readonly WidgetTicketEntry[]): string[];
  /** Stamp a message with the instance's ticket, or queue it while none is held. */
  stamp(instanceId: string, message: unknown, refresh?: boolean): StampResult;
  /** The held ticket for an instance, or undefined. */
  current(instanceId: string): HeldWidgetTicket | undefined;
  /** Take and clear the queued (unstamped) messages for an instance. */
  drain(instanceId: string): unknown[];
}

export function createWidgetTicketHold(): WidgetTicketHold {
  const tickets = new Map<string, HeldWidgetTicket>();
  const pending = new Map<string, unknown[]>();

  function hold(list: readonly WidgetTicketEntry[]): string[] {
    const flushed: string[] = [];
    for (const entry of list) {
      if (!entry || typeof entry.instanceId !== "string" || typeof entry.ticket !== "string") continue;
      tickets.set(entry.instanceId, { ticket: entry.ticket, exp: typeof entry.exp === "number" ? entry.exp : 0 });
      if (pending.has(entry.instanceId)) flushed.push(entry.instanceId);
    }
    return flushed;
  }

  function stamp(instanceId: string, message: unknown, refresh = false): StampResult {
    const held = tickets.get(instanceId);
    if (!held) {
      const queue = pending.get(instanceId) ?? [];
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
    return tickets.get(instanceId);
  }

  function drain(instanceId: string): unknown[] {
    const queue = pending.get(instanceId) ?? [];
    pending.delete(instanceId);
    return queue;
  }

  return { hold, stamp, current, drain };
}

/** Milliseconds until a ticket should be refreshed (exp − 60 s), floored to 1 s. */
export function refreshDelayMs(exp: number, now: number): number {
  const delay = (exp - 60) * 1000 - now;
  return delay < 1000 ? 1000 : delay;
}
