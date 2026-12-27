import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { redactDeep, redactUrl } from "../src/shared/redact";

const REDACTED = "[redacted]";
const CIRCULAR = "[circular]";

/** Obviously fake secrets. None of these looks like a real credential. */
const FAKE = {
  obsPassword: "fake-obs-password-0000",
  clientSecret: "fake-client-secret-0000",
  queryToken: "fake-query-token-0000",
  apiKey: "fake-api-key-value-0000",
  privateKey: "-----BEGIN FAKE PRIVATE KEY-----0000",
  bearer: "FAKE-BEARER-VALUE-0000",
  oauth: "FAKE-OAUTH-VALUE-0000",
};

describe("redactDeep", () => {
  it("redacts a secret-shaped key at any depth and inside arrays, and leaves the rest of the shape", () => {
    const input = {
      desk: {
        overlays: {
          alerts: { obs: { host: "127.0.0.1", port: 4455, password: FAKE.obsPassword, connect: true } },
        },
        channels: {
          youtube: { channelId: `UC${"f".repeat(22)}`, clientId: "fake-client-id-0000", clientSecret: FAKE.clientSecret },
        },
      },
      hooks: [{ name: "fake hook", url: `https://hooks.example/in?token=${FAKE.queryToken}` }],
      connections: [{ label: "Fake provider", apiKey: FAKE.apiKey, baseUrl: "https://api.example.invalid/v1" }],
      google: {
        service_account: {
          private_key: FAKE.privateKey,
          private_key_id: "fake-key-id-0000",
          client_email: "fake@example.invalid",
        },
      },
    };

    const out = redactDeep(input);

    expect(out).toEqual({
      desk: {
        overlays: {
          alerts: { obs: { host: "127.0.0.1", port: 4455, password: REDACTED, connect: true } },
        },
        channels: {
          youtube: { channelId: `UC${"f".repeat(22)}`, clientId: "fake-client-id-0000", clientSecret: REDACTED },
        },
      },
      hooks: [{ name: "fake hook", url: "hooks.example/in" }],
      connections: [{ label: "Fake provider", apiKey: REDACTED, baseUrl: "api.example.invalid/v1" }],
      google: {
        service_account: {
          private_key: REDACTED,
          private_key_id: REDACTED,
          client_email: "fake@example.invalid",
        },
      },
    });
    const text = JSON.stringify(out);
    for (const value of Object.values(FAKE)) expect(text).not.toContain(value);
  });

  it("redacts a secret-shaped key whatever type its value is", () => {
    const input = { token: null, secret: 0, password: false, apiKey: { nested: "fake" }, session: ["fake", 1] };
    expect(redactDeep(input)).toEqual({
      token: REDACTED,
      secret: REDACTED,
      password: REDACTED,
      apiKey: REDACTED,
      session: REDACTED,
    });
  });

  it("matches the key by shape, in any casing or spacing", () => {
    const keys = [
      "token",
      "Token",
      "ACCESS_TOKEN",
      "accessToken",
      "refresh_token",
      "RefreshToken",
      "id_token",
      "clientSecret",
      "client_secret",
      "device_code",
      "deviceCode",
      "api_key",
      "apiKey",
      "API-KEY",
      "x-api-key",
      "PRIVATE_KEY",
      "privateKey",
      "private-key",
      "authorization",
      "Authorization",
      "cookie",
      "Cookie",
      "set-cookie",
      "credential",
      "credentials",
      "session",
      "sessionId",
      "SESSION",
      "password",
      "PASSWORD",
      "obsPassword",
      "passwd",
      "PASSWD",
      "pwd",
      "secret",
      "SECRET",
      "twitchOAuth",
      "bearerToken",
    ];
    const input = Object.fromEntries(keys.map((key) => [key, 0]));
    expect(redactDeep(input)).toEqual(Object.fromEntries(keys.map((key) => [key, REDACTED])));
  });

  it("redacts jwt-shaped key names too (#853)", () => {
    expect(redactDeep({ jwt: "a", seJwt: "b", jwtToken: "c", jwt_token: "d" })).toEqual({
      jwt: REDACTED,
      seJwt: REDACTED,
      jwtToken: REDACTED,
      jwt_token: REDACTED,
    });
  });

  it("covers every name the two sources of truth use", () => {
    // The argument names in the SECRET regex of redact.ts, in its own snake_case and in camelCase.
    const names = fs.readFileSync("src/shared/redact.ts", "utf8").match(/"\?\(\?:([\w|]+)\)"\?\\s\*\[:=\]/)?.[1]?.split("|") ?? [];
    expect(names.length).toBeGreaterThan(3);
    for (const name of names) {
      const camel = name.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
      expect(redactDeep({ [name]: 0, [camel]: 0 }), name).toEqual({ [name]: REDACTED, [camel]: REDACTED });
    }
    // The secret names among the refused argument names of mcp-policy.ts.
    const refused = fs.readFileSync("src/shared/mcp-policy.ts", "utf8").match(/const REFUSED_KEYS = new Set\(\[([^\]]*)\]\)/)?.[1] ?? "";
    for (const name of ["secret", "token", "authorization"]) {
      expect(refused, name).toContain(`"${name}"`);
      expect(redactDeep({ [name]: 0 }), name).toEqual({ [name]: REDACTED });
    }
  });

  it("leaves only the host and path of a URL", () => {
    expect(redactDeep({ webhook: `https://hooks.example/in?token=${FAKE.queryToken}&sig=fake-signature#fake-fragment` })).toEqual({
      webhook: "hooks.example/in",
    });
    // A name or password before the host goes too.
    expect(redactDeep({ relay: "https://fakeuser:fakepass@relay.example.com:8443/a/b?token=fake" })).toEqual({
      relay: "relay.example.com:8443/a/b",
    });
    const urls = ["wss://127.0.0.1:4455/obs", "irc://irc.chat.example:6697", "https://hooks.example"];
    expect(redactDeep(urls)).toEqual(["127.0.0.1:4455/obs", "irc.chat.example:6697", "hooks.example/"]);
  });

  it("redacts a bearer token inside free text", () => {
    const out = redactDeep({ error: `GET https://api.example.invalid/v1 failed: Authorization: Bearer ${FAKE.bearer}`, detail: `bot down oauth:${FAKE.oauth}` }) as Record<string, string>;
    expect(out.error).not.toContain(FAKE.bearer);
    expect(out.error).toContain("Authorization: Bearer [redacted]");
    expect(out.detail).not.toContain(FAKE.oauth);
    expect(out.detail).toBe("bot down oauth:[redacted]");
  });

  it("does not take a scheme alone for a URL", () => {
    const kept = ["Live: cooking stream", "Usage: !lurk <minutes>", "note: buy milk", "C:\\fake\\path", "12:30"];
    expect(redactDeep(kept)).toEqual(kept);
    expect(redactDeep({ mail: "mailto:someone@example.invalid", file: "file:///fake/path" })).toEqual({
      mail: "mailto:someone@example.invalid",
      file: "file:///fake/path",
    });
  });

  it("marks a reference back to a value still being copied as circular", () => {
    const row: Record<string, unknown> = { name: "fake command" };
    row.self = row;
    expect(redactDeep(row)).toEqual({ name: "fake command", self: CIRCULAR });

    const list: unknown[] = [1];
    list.push(list);
    expect(redactDeep(list)).toEqual([1, CIRCULAR]);

    const first: Record<string, unknown> = { id: "fake-first" };
    const second: Record<string, unknown> = { id: "fake-second", friend: first };
    first.enemies = [second];
    expect(redactDeep(first)).toEqual({ id: "fake-first", enemies: [{ id: "fake-second", friend: CIRCULAR }] });
    expect(() => JSON.stringify(redactDeep(first))).not.toThrow();
  });

  it("copies a value that appears twice, which is shared and not circular", () => {
    const shared = { host: "127.0.0.1" };
    const out = redactDeep({ a: shared, b: shared }) as Record<string, Record<string, unknown>>;
    expect(out).toEqual({ a: { host: "127.0.0.1" }, b: { host: "127.0.0.1" } });
    expect(out.a).not.toBe(out.b);
  });

  it("copies six levels of nesting and marks whatever is below them", () => {
    const root: Record<string, unknown> = {};
    let node = root;
    for (let level = 1; level <= 8; level += 1) {
      const next: Record<string, unknown> = { level };
      node.child = next;
      node = next;
    }
    let out = redactDeep(root) as Record<string, unknown>;
    for (let level = 1; level <= 5; level += 1) out = out.child as Record<string, unknown>;
    expect(out).toEqual({ level: 5, child: REDACTED });
  });

  it("copies the first 64 items of an array", () => {
    const out = redactDeep(Array.from({ length: 70 }, (_, index) => `item-${index}`));
    expect(out).toEqual(Array.from({ length: 64 }, (_, index) => `item-${index}`));
  });

  it("turns anything that is not plain data into a marker instead of throwing", () => {
    class Fake {
      value = "fake";
    }
    const values = [new Date(0), new Map([["token", "fake"]]), new Set([1]), new Uint8Array([1, 2]), new Error("fake"), new Fake(), () => "fake", Symbol("fake"), 123n, undefined];
    expect(redactDeep(values)).toEqual(values.map(() => REDACTED));
    expect(redactDeep({ error: undefined, at: new Date(0) })).toEqual({ error: REDACTED, at: REDACTED });
    expect(redactDeep(undefined)).toBe(REDACTED);
    expect(redactDeep(10n)).toBe(REDACTED);
    // A getter is not called to get its value.
    let calls = 0;
    const lazy = { plain: "kept" };
    Object.defineProperty(lazy, "lazy", {
      enumerable: true,
      get: () => {
        calls += 1;
        return "fake-lazy-value";
      },
    });
    expect(redactDeep(lazy)).toEqual({ plain: "kept", lazy: REDACTED });
    expect(calls).toBe(0);
    // An object that throws when its keys are read does not take the caller down.
    const hostile = new Proxy({}, { ownKeys: () => { throw new Error("fake failure"); } });
    expect(() => redactDeep({ hostile })).not.toThrow();
    expect(redactDeep({ hostile })).toBe(REDACTED);
  });

  it("never copies a __proto__ key onto the result", () => {
    const out = redactDeep(JSON.parse('{"__proto__":{"polluted":"fake"},"safe":"kept"}'));
    expect(out).toEqual({ safe: "kept" });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(JSON.stringify(out)).toBe('{"safe":"kept"}');
  });

  it("passes numbers, booleans, and null through, and leaves the value it was given alone", () => {
    const scalars = { count: 0, ratio: -1.5, big: 1_000_000, on: true, off: false, none: null, list: [0, false, null] };
    expect(redactDeep(scalars)).toEqual(scalars);
    expect(redactDeep(42)).toBe(42);
    expect(redactDeep(true)).toBe(true);
    expect(redactDeep(null)).toBe(null);

    const input = { obs: { password: FAKE.obsPassword }, hooks: [{ url: `https://hooks.example/in?token=${FAKE.queryToken}` }] };
    const out = redactDeep(input) as typeof input;
    expect(out.obs).toEqual({ password: REDACTED });
    expect(input.obs.password).toBe(FAKE.obsPassword);
    expect(input.hooks[0].url).toContain(FAKE.queryToken);
    expect(out.obs).not.toBe(input.obs);
    expect(out.hooks[0]).not.toBe(input.hooks[0]);
  });

  it("leaves ordinary config values as they are", () => {
    const settings = {
      twitchClientId: "fakeclientid0123",
      twitchChannel: "examplechannel",
      youtubeChannelId: `UC${"f".repeat(22)}`,
      kickRelayUrl: "",
      overlayPort: 9173,
      alwaysOnTop: false,
      autoImportFirebot: true,
      appearance: "dark",
      updateCheck: true,
      platforms: { confirmed: true, enabled: ["twitch", "youtube"] },
      obs: { host: "127.0.0.1", port: 4455, connect: true, allowRemote: false },
      bot: {
        commands: [{ name: "lurk", response: "Usage: !lurk <minutes>", enabled: true, cooldown: 30 }],
        timers: [{ name: "fake timer", text: "Live: cooking stream", minutes: 15, enabled: false }],
        prefix: "!",
        windowsPath: "C:\\fake\\path",
      },
    };
    expect(redactDeep(settings)).toEqual(settings);
  });
});

describe("redactUrl", () => {
  it("keeps the host and path, and drops the userinfo, the query, and the fragment", () => {
    expect(redactUrl("https://hooks.example/in?token=fake-query-token&sig=fake-signature#fake-fragment")).toBe("hooks.example/in");
    expect(redactUrl("https://fakeuser:fakepass@hooks.example.com:8443/a/b?token=fake-query-token")).toBe("hooks.example.com:8443/a/b");
    expect(redactUrl("wss://127.0.0.1:4455/obs")).toBe("127.0.0.1:4455/obs");
    expect(redactUrl("https://hooks.example")).toBe("hooks.example/");
  });

  it("passes a value that is not a URL through redact()", () => {
    expect(redactUrl("not a url")).toBe("not a url");
    expect(redactUrl("")).toBe("");
    expect(redactUrl("Live: cooking stream")).toBe("Live: cooking stream");
    expect(redactUrl(`Authorization: Bearer ${FAKE.bearer}`)).toBe("Authorization: Bearer [redacted]");
    expect(redactUrl("12:30")).toBe("12:30");
  });
});
