/**
 * The media credential (W3.4). Kept in its own module so the shared page-ticket
 * set — and therefore every overlay bundle that does not carry the alerts
 * script — stays byte-identical on the desktop.
 */

import { ticketFor, type PageTicketSet } from "./page-tickets.ts";

/**
 * Add the page's `doc` credential to a redeem-media or shoutout-clip URL. The
 * URL API keeps any existing `?job=` parameter, so parameter order on the wire
 * is not something the server relies on. When the page was served without a
 * `doc` ticket (desktop), the path is returned exactly as given.
 */
export function withDocTicket(path: string, tickets: PageTicketSet | null | undefined, base = "http://overlay.local"): string {
  const ticket = ticketFor(tickets, "doc");
  if (!ticket) return path;
  const url = new URL(path, base);
  url.searchParams.set("doc", ticket);
  return `${url.pathname}${url.search}`;
}
