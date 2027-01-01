import { isIP } from "node:net";

/**
 * The portal bind contract for the bot CLI.
 *
 * An explicit IP literal in STREAMCLERIC_BOT_BIND is honored as given:
 * desktop self-hosters use "0.0.0.0" to reach the portal across their
 * LAN, and hosted tenant machines pass "::" because the Fly private
 * network the control plane probes over is IPv6-only (a 0.0.0.0 bind
 * answers nothing there, which failed the first live provisioning).
 * Anything else - unset, empty, or a non-literal value such as a
 * hostname - keeps the loopback default, so a typo can never widen
 * the bind by accident.
 */
export function resolveBotBind(raw: string | undefined): string {
  const requested = raw?.trim();
  return requested && isIP(requested) ? requested : "127.0.0.1";
}

/**
 * Format a bind host as a URL authority. IPv6 literals need brackets in
 * a URL ("http://[::]:4788"); hostnames and IPv4 literals pass through.
 * The portal builds request URLs from its bind host, and an unbracketed
 * "::" makes every one of them throw "Invalid URL".
 */
export function formatUrlAuthority(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}
