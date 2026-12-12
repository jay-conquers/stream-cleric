import { brand } from "../shared/brand";

/**
 * Policy for the packaged renderer (`stream-cleric://app/`).
 * `media-src` keeps the chat chime's HTMLAudioElement blob fallback from being blocked.
 * `frame-src` is only the loopback overlay server. The port is chosen in Settings, so the
 * host is fixed and the port is any loopback port. Nothing else in this policy is opened up.
 *
 * The desk preview loads that loopback page in an iframe. The overlay page, the chat
 * frame, and package widgets inline their scripts. Widget responses already send their
 * own policy. This one is not written onto those responses: `script-src 'self'` would
 * refuse the inline scripts, and it would replace the widget sandbox.
 */
export const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: http://127.0.0.1:* http://localhost:* https://static-cdn.jtvnw.net https://cdn.betterttv.net https://cdn.frankerfacez.com https://cdn.7tv.app https://yt3.ggpht.com https://yt3.googleusercontent.com https://i.ytimg.com https://lh3.googleusercontent.com https://files.kick.com https://kick.com",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "frame-src http://127.0.0.1:* http://localhost:*",
].join("; ");

/**
 * Headers to pass back from `webRequest.onHeadersReceived`.
 * The packaged renderer gets `PAGE_CSP`. Every other response, including the
 * loopback overlay preview and a package widget document, keeps the headers
 * the server sent.
 */
export function pageCspResponse(
  url: string,
  responseHeaders?: Record<string, string[]>,
): { responseHeaders?: Record<string, string | string[]> } {
  if (!packagedRendererUrl(url)) return responseHeaders ? { responseHeaders } : {};
  const headers: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(responseHeaders ?? {})) {
    if (key.toLowerCase() === "content-security-policy") continue;
    headers[key] = value;
  }
  headers["Content-Security-Policy"] = [PAGE_CSP];
  return { responseHeaders: headers };
}

function packagedRendererUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === `${brand.protocol}:` && parsed.hostname.toLowerCase() === "app";
  } catch {
    return false;
  }
}
