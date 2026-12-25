export interface OverlayPages {
  combined: string;
  alerts: string;
  chat: string;
}

/** The four overlay documents the desk can hand out, each already keyed. */
export interface OverlayKeyedPages extends OverlayPages {
  tts: string;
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

/**
 * The URL for one logical overlay page, keeping the same origin. URL API
 * composition, not string surgery: a keyed URL's query is preserved unless the
 * caller asks to clear it.
 */
export function overlayPageUrl(pageUrl: string, pathname: string, options: { keepQuery?: boolean } = {}): string {
  try {
    const url = new URL(pageUrl);
    url.pathname = pathname;
    if (!options.keepQuery) {
      url.search = "";
      url.hash = "";
    }
    return url.toString();
  } catch {
    return pageUrl;
  }
}

/** Split a chat or alerts overlay URL into the combined page and the two older pages. */
export function overlayLinks(pageUrl: string): OverlayPages {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return { combined: pageUrl, alerts: pageUrl, chat: pageUrl };
  }
  const match = /^(.*)\/overlay(?:\/(?:alerts|chat))?\/?$/.exec(url.pathname);
  if (!match) return { combined: pageUrl, alerts: pageUrl, chat: pageUrl };
  const base = match[1] ?? "";
  const combined = new URL(url.toString());
  combined.pathname = `${base}/overlay`;
  combined.search = "";
  combined.hash = "";
  return {
    combined: combined.toString(),
    alerts: overlayPageUrl(combined.toString(), `${base}/overlay/alerts`),
    chat: overlayPageUrl(combined.toString(), `${base}/overlay/chat`),
  };
}

/** Add the root key to one overlay URL. The key only ever lives in the transient URL. */
export function keyedOverlayUrl(url: string, key: string, extra?: Record<string, string>): string {
  const next = new URL(url);
  next.searchParams.set("key", key);
  for (const [name, value] of Object.entries(extra ?? {})) next.searchParams.set(name, value);
  return next.toString();
}

/**
 * The keyed page set for the desk. Composed with the URL API at the point of
 * use from the unkeyed status snapshot (design §4/F9); callers never write the
 * result into a snapshot, setting, or diagnostic.
 */
export function keyedOverlayPages(pages: OverlayPages, key: string): OverlayKeyedPages {
  const combined = keyedOverlayUrl(pages.combined, key);
  return {
    combined,
    alerts: keyedOverlayUrl(pages.alerts, key),
    chat: keyedOverlayUrl(pages.chat, key),
    tts: keyedOverlayUrl(overlayPageUrl(pages.combined, "/overlay/tts"), key),
  };
}
