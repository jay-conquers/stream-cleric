const SECRET =
  /(?:oauth:|bearer\s+|authorization:\s*oauth\s+)[a-z0-9._\-+/=]+|(?<![A-Za-z0-9_])"?(?:access_token|refresh_token|device_code|client_secret|id_token|jwt|jwt_token|jwtToken|seJwt|token)"?\s*[:=]\s*"?[^"&\s,}]+|ya29\.[a-z0-9_\-]+/gi;

/**
 * The credential pattern `redact()` removes. Exposed so the diagnostics proof
 * test can assert the assembled bundle carries no match of it.
 */
export const SECRET_PATTERN = SECRET;

export function redact(value: string): string {
  return value.replace(SECRET, (match) => {
    const key = match.match(/access_token|refresh_token|device_code|client_secret|id_token|oauth:|bearer|authorization/i);
    if (!key) return "[redacted]";
    const label = key[0].toLowerCase().replace(/\s+/g, " ");
    if (label.startsWith("bearer")) return "Bearer [redacted]";
    if (label.startsWith("authorization")) return "Authorization: OAuth [redacted]";
    if (label.startsWith("oauth:")) return "oauth:[redacted]";
    return `${key[0]}=[redacted]`;
  });
}

export function redactError(err: unknown): string {
  if (err instanceof Error) return redact(err.message);
  return redact(String(err));
}

const REDACTED = "[redacted]";
const CIRCULAR = "[circular]";

/**
 * Keys whose value is a secret whatever it is. A key matches when it contains
 * one of these, ignoring case, so `clientSecret`, `client_secret`, and
 * `client-secret` all do. JWT-shaped names (`jwt`, `seJwt`, `jwtToken`) are
 * secrets too: a token named after its format is still a bearer credential.
 *
 * The list starts from the two places the app already names secrets:
 *  - the SECRET regex above, which pulls OAuth material out of free text by the
 *    argument names access_token, refresh_token, device_code, client_secret,
 *    id_token, and the jwt-shaped names, and by the `oauth:` and `bearer` prefixes;
 *  - the refused argument names in src/shared/mcp-policy.ts (REFUSED_KEYS),
 *    which refuse `secret`, `token`, and `authorization`.
 * `token`, `secret`, `device` + `code`, `oauth`, and `bearer` cover the first;
 * `token`, `secret`, and `authorization` cover the second. The rest are other
 * usual spellings of the same kinds of value, which a settings slice or a bot
 * record may use instead: password (the OBS one included), passwd, pwd,
 * API key, private key, cookie, credential, session, and jwt, since a session
 * id and a JWT are both bearer secrets. A plain `key` is left off: it names as
 * many harmless things as secrets.
 */
const SECRET_KEY =
  /token|secret|oauth|bearer|device[-_ ]?code|authorization|pass(?:word|wd)|pwd|api[-_ ]?key|private[-_ ]?key|cookie|credential|session|jwt/i;

/**
 * A URL with only its host and path left. The userinfo (a name or password),
 * the query string, and the fragment are dropped: a webhook URL carries its
 * token in the query, which is what this rule is for. A value that is not a
 * URL comes back through redact(). A scheme alone does not make a URL:
 * `Live: cooking stream` parses as a `live:` address with no host, and stays
 * as it is.
 */
export function redactUrl(value: string): string {
  let host = "";
  let pathname = "";
  try {
    const url = new URL(value);
    host = url.host;
    pathname = url.pathname;
  } catch {
    // Not a URL.
  }
  if (!host) return redact(value);
  return redact(`${host}${pathname}`);
}

/**
 * Text with every URL inside it reduced the way redactUrl reduces a value that
 * is a URL, plus the path-token rule the bot change record uses. The
 * difference that matters: a URL pasted inside a sentence is not itself a
 * URL string, so redactDeep only runs redact() over the sentence and a
 * webhook token in its query or path survives. This finds each `http(s)://`
 * run, drops any name/password, query, and fragment, shapes path segments
 * that could be tokens, and leaves the rest of the sentence as it was.
 * The path rule is the bot record's (packages/bot/src/change-log.ts): a
 * segment of 12 or more characters, or all digits and at least 10 long, is a
 * credential shape. Route words such as `api`, `webhooks`, and `services`
 * stay, so a support bundle still says which service a hook used.
 */
export function redactText(value: string): string {
  return redact(value).replace(URL_IN_TEXT, (match) => {
    // A sentence's punctuation is not part of the URL.
    const trailing = match.match(URL_TRAILING)?.[0] ?? "";
    const body = trailing ? match.slice(0, match.length - trailing.length) : match;
    return `${redactUrlShapeInText(body)}${trailing}`;
  });
}

/** A ticket token in free text: `v1.<base64url payload>.<base64url signature>`. */
const TICKET_TOKEN = /v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}/g;
/** A `ticket=`, `key=`, or `doc=` query parameter whose value is a secret shape. */
const OVERLAY_PARAM = /([?&](?:ticket|key|doc)=)[A-Za-z0-9_.-]+/gi;

/**
 * A prose scrub for the overlay-auth secrets (audit F7). `redactUrl` strips the
 * query only when the whole value is a URL; a sentence carrying a keyed overlay
 * URL falls back to `redact()`, which leaves `ticket=`/`key=`/`doc=` values and
 * bare `v1.…` ticket strings intact. This removes those shapes wherever they sit.
 */
export function redactProse(value: string): string {
  return redactUrl(value).replace(TICKET_TOKEN, "[redacted]").replace(OVERLAY_PARAM, "$1[redacted]");
}

/** A URL run inside a sentence: conservative, http(s) only, stopping at whitespace or a quote. */
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;
/** Punctuation a sentence leaves after a URL. */
const URL_TRAILING = /[.,;:!?)\]}'"]+$/;
/** A path segment this long is not a route word. A route is made of short words such as api, webhooks, and services. */
const LONG_SEGMENT = 12;
/** A path segment that is an id: all digits, and long enough to be one. */
const ID_SEGMENT = /^\d{10,}$/;

/** A URL found in text, with its secret-bearing parts removed. */
function redactUrlShapeInText(value: string): string {
  let host = "";
  let segments: string[] = [];
  try {
    const url = new URL(value);
    host = url.host;
    segments = url.pathname.split("/").map(shapeSegment);
  } catch {
    return redact(value);
  }
  if (!host) return redact(value);
  return redact(`${host}${segments.join("/")}`);
}

function shapeSegment(segment: string): string {
  let text: string;
  try {
    text = decodeURIComponent(segment);
  } catch {
    return REDACTED;
  }
  // A percent sign left after one decoding was encoded again. No route does that.
  if (text.includes("%")) return REDACTED;
  return text.length >= LONG_SEGMENT || ID_SEGMENT.test(text) ? REDACTED : segment;
}

/** Nothing below this many levels of nesting. The same bound the MCP audit keeps its detail fields within. */
const DEPTH_MAX = 6;
/** The first this many items of an array, the same bound the MCP audit keeps its detail fields within. */
const ARRAY_MAX = 64;

/**
 * A redacted copy of plain data: objects, arrays, and the values JSON has.
 * The value that goes in is not changed, and the copy never shares a
 * container with it.
 *
 *  - A secret-shaped key (SECRET_KEY) has "[redacted]" for its value, whatever
 *    the value is and however deep it sits.
 *  - A string that is a URL keeps its host and path only (redactUrl). Every
 *    other string goes through redact().
 *  - Numbers, booleans, and null pass as they are.
 *  - Anything else is not plain data and becomes "[redacted]": undefined, a
 *    bigint, a symbol, a function, and an object that is neither a plain
 *    object nor an array, so a class instance, a Date, a Map, and their kind.
 *  - A reference back to a value still being copied is "[circular]".
 *
 * The copy is bounded like the MCP audit's detail fields (src/main/mcp-audit.ts):
 * DEPTH_MAX levels of nesting and ARRAY_MAX items per array. It never throws,
 * and it never runs code from the value: a getter is copied as "[redacted]"
 * rather than called. What comes out is always data JSON can serialize.
 */
export function redactDeep(value: unknown): unknown {
  try {
    return copy(value, 0, new Set(), redactUrl);
  } catch {
    // A hostile object (a Proxy that throws on its own keys) is not plain data either.
    return REDACTED;
  }
}

/**
 * A redacted copy of plain data that also scrubs secret-shaped VALUES inside
 * prose. It has the same rules and bounds as redactDeep, except every string
 * goes through redactText: a webhook URL pasted inside a sentence loses its
 * query, fragment, and credential-shaped path segments, and jwt-shaped
 * `key=value` carries are marked, rather than only a value that is itself a
 * URL being shaped.
 */
export function redactTextDeep(value: unknown): unknown {
  try {
    return copy(value, 0, new Set(), redactText);
  } catch {
    return REDACTED;
  }
}

/** The copy of one value. `ancestors` holds every container above it, which is how a cycle is told from a shared reference. */
function copy(value: unknown, depth: number, ancestors: Set<object>, scrubString: (text: string) => string): unknown {
  if (value === null) return null;
  if (typeof value === "string") return scrubString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value !== "object") return REDACTED;
  if (ancestors.has(value)) return CIRCULAR;
  if (depth >= DEPTH_MAX) return REDACTED;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.slice(0, ARRAY_MAX).map((item) => copy(item, depth + 1, ancestors, scrubString));
    if (!isPlainObject(value)) return REDACTED;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      // Assigning this key to a `{}` would set a prototype, not a field.
      if (key === "__proto__") continue;
      if (SECRET_KEY.test(key)) {
        out[key] = REDACTED;
        continue;
      }
      const own = Object.getOwnPropertyDescriptor(value, key);
      out[key] = copy(own && "value" in own ? own.value : REDACTED, depth + 1, ancestors, scrubString);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/** Made by `{}`, `Object.create(null)`, JSON, or a structured clone. Nothing with a class's prototype. */
function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
