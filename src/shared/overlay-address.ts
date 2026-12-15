export interface OverlayPages {
  combined: string;
  alerts: string;
  chat: string;
}

/**
 * Prefix a path the overlay page requests.
 * An empty prefix, which is what the desktop serves, returns the path unchanged.
 */
export function overlayAsset(prefix: string, path: string): string {
  const tail = path.startsWith("/") ? path : `/${path}`;
  const base = prefix.trim().replace(/\/+$/, "");
  if (!base || base === "/") return tail;
  return `${base.startsWith("/") ? base : `/${base}`}${tail}`;
}

/** The three overlay pages on the desk's loopback server. The window displays these; it does not build them. */
export function overlayPages(host: string, port: number): OverlayPages {
  const root = `http://${host}:${port}`;
  return {
    combined: `${root}/overlay`,
    alerts: `${root}/overlay/alerts`,
    chat: `${root}/overlay/chat`,
  };
}

export function overlayEndpoint(listening: boolean, host: string, port: number): {
  listening: boolean;
  host: string;
  port: number;
  urls: OverlayPages;
} {
  return { listening, host, port, urls: overlayPages(host, port) };
}

export const OVERLAY_PORT_ERROR = "Overlay port must be between 1024 and 65535.";

/** The desk and the settings file share this check so the two copies cannot drift. */
export function overlayPortError(port: number): string | null {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return OVERLAY_PORT_ERROR;
  return null;
}

/** Split a chat or alerts overlay URL into the combined page and the two older pages. */
export function overlayLinks(pageUrl: string): OverlayPages {
  const base = pageUrl.replace(/\/overlay(?:\/(?:alerts|chat))?\/?$/, "");
  if (!base || base === pageUrl) return { combined: pageUrl, alerts: pageUrl, chat: pageUrl };
  return {
    combined: `${base}/overlay`,
    alerts: `${base}/overlay/alerts`,
    chat: `${base}/overlay/chat`,
  };
}
