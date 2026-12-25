/**
 * The page-side ticket set (SA-3). A served document carries one ticket per
 * socket scope the page can use; `ticket-refresh` frames replace one scope at a
 * time. The set lives only in the page's own closure (design §4/§5).
 */

export type PageTicketSet = Record<string, string>;

/** The current ticket for one scope, or "" when the page was served without one. */
export function ticketFor(tickets: PageTicketSet | null | undefined, scope: string): string {
  if (!tickets || typeof scope !== "string") return "";
  const value = tickets[scope];
  return typeof value === "string" ? value : "";
}

/** Apply a `{type:"ticket-refresh", scope, ticket}` frame. True when it was one. */
export function applyTicketRefresh(
  tickets: PageTicketSet,
  message: unknown,
): boolean {
  if (!message || typeof message !== "object") return false;
  const row = message as { type?: unknown; scope?: unknown; ticket?: unknown };
  if (row.type !== "ticket-refresh" || typeof row.scope !== "string" || typeof row.ticket !== "string") return false;
  if (!row.ticket) return false;
  tickets[row.scope] = row.ticket;
  return true;
}

/**
 * Add `?ticket=` for the scope to a page-relative socket path. The URL API does
 * the composition, so existing preset/editor/layout parameters survive.
 */
export function withSocketTicket(
  path: string,
  scope: string,
  tickets: PageTicketSet | null | undefined,
  base = "http://overlay.local",
): string {
  const ticket = ticketFor(tickets, scope);
  if (!ticket) return path;
  const url = new URL(path, base);
  url.searchParams.set("ticket", ticket);
  return `${url.pathname}${url.search}`;
}

/** The path of an HTTP status probe for an authenticated socket attempt. */
export function socketStatusProbePath(socketPath: string, scope: string, tickets: PageTicketSet | null | undefined): string {
  const url = new URL("/overlay/socket-status", "http://overlay.local");
  url.searchParams.set("path", socketPath);
  const ticket = ticketFor(tickets, scope);
  if (ticket) url.searchParams.set("ticket", ticket);
  return `${url.pathname}${url.search}`;
}
