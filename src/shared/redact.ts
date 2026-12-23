const SECRET =
  /(?:oauth:|bearer\s+|authorization:\s*oauth\s+)[a-z0-9._\-+/=]+|"?(?:access_token|refresh_token|device_code|client_secret|id_token)"?\s*[:=]\s*"?[^"&\s,}]+|ya29\.[a-z0-9_\-]+/gi;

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
 * `client-secret` all do.
 *
 * The list starts from the two places the app already names secrets:
 *  - the SECRET regex above, which pulls OAuth material out of free text by the
 *    argument names access_token, refresh_token, device_code, client_secret,
 *    and id_token, and by the `oauth:` and `bearer` prefixes;
 *  - the refused argument names in src/shared/mcp-policy.ts (REFUSED_KEYS),
 *    which refuse `secret`, `token`, and `authorization`.
 * `token`, `secret`, `device` + `code`, `oauth`, and `bearer` cover the first;
 * `token`, `secret`, and `authorization` cover the second. The rest are other
 * usual spellings of the same kinds of value, which a settings slice or a bot
 * record may use instead: password (the OBS one included), passwd, pwd,
 * API key, private key, cookie, credential, and session, since a session id
 * is itself a bearer secret. A plain `key` is left off: it names as many
 * harmless things as secrets.
 */
const SECRET_KEY =
  /token|secret|oauth|bearer|device[-_ ]?code|authorization|pass(?:word|wd)|pwd|api[-_ ]?key|private[-_ ]?key|cookie|credential|session/i;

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
    return copy(value, 0, new Set());
  } catch {
    // A hostile object (a Proxy that throws on its own keys) is not plain data either.
    return REDACTED;
  }
}

/** The copy of one value. `ancestors` holds every container above it, which is how a cycle is told from a shared reference. */
function copy(value: unknown, depth: number, ancestors: Set<object>): unknown {
  if (value === null) return null;
  if (typeof value === "string") return redactUrl(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value !== "object") return REDACTED;
  if (ancestors.has(value)) return CIRCULAR;
  if (depth >= DEPTH_MAX) return REDACTED;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.slice(0, ARRAY_MAX).map((item) => copy(item, depth + 1, ancestors));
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
      out[key] = copy(own && "value" in own ? own.value : REDACTED, depth + 1, ancestors);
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
