import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Logger } from "../src/shared/logger";
import { TokenStore } from "../src/main/tokens";
import { TwitchAuth } from "../src/main/twitch/oauth";
import { REQUIRED_SCOPES } from "../src/shared/scopes";
import { expectPrivateMode } from "./expect-mode";

describe("twitch device login", () => {
  it("polls until approval, stores a 0600 token, and never logs the token", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-oauth-"));
    const tokens = new TokenStore(dir);
    const log = new Logger(null);
    const calls: { url: string; body?: string; authorization?: string }[] = [];
    let polls = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        body: typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : undefined,
        authorization: headers.get("authorization") ?? undefined,
      });
      if (url.endsWith("/device")) {
        return json({
          device_code: "device-TEST",
          user_code: "ABCDEFGH",
          verification_uri: "https://www.twitch.tv/activate?public=true&device-code=ABCDEFGH",
          expires_in: 1800,
          interval: 0,
        });
      }
      if (url.endsWith("/token") && polls === 0) {
        polls += 1;
        return json({ status: 400, message: "authorization pending" }, 400);
      }
      if (url.endsWith("/token")) {
        return json({
          access_token: "access-TESTTOKEN",
          refresh_token: "refresh-TESTTOKEN",
          expires_in: 14000,
          scope: ["chat:read"],
        });
      }
      expect(headers.get("authorization")).toBe("OAuth access-TESTTOKEN");
      return json({
        client_id: "client1234567890",
        login: "examplechannel",
        user_id: "4242",
        scopes: [...REQUIRED_SCOPES],
        expires_in: 14000,
      });
    };
    let opened = "";
    const auth = new TwitchAuth({
      clientId: () => "client1234567890",
      tokens,
      log,
      fetchImpl,
      openBrowser: async (url) => {
        opened = url;
      },
      onChange: () => undefined,
    });
    await auth.login();
    expect(opened).toContain("https://www.twitch.tv/activate");
    expect(calls[0]?.body).toContain("channel%3Amanage%3Abroadcast");
    expect(calls[0]?.body).toContain("user%3Aread%3Achat");
    expect(calls[0]?.body).toContain("moderator%3Aread%3Awarnings");
    expect(calls[0]?.body).toContain("moderator%3Aread%3Afollowers");
    expect(calls[0]?.body).toContain("moderator%3Amanage%3Achat_messages");
    expect(calls[0]?.body).toContain("moderator%3Amanage%3Abanned_users");
    expect(calls[0]?.body).toContain("moderator%3Aread%3Achatters");
    expect(calls[0]?.body).not.toContain("channel%3Aread%3Asubscriptions");
    expect(tokens.current?.login).toBe("examplechannel");
    expect(tokens.current?.accessToken).toBe("access-TESTTOKEN");
    expectPrivateMode(tokens.file, 0o600);
    expect(auth.state().missingScopes).toEqual([]);
    const logged = log.lines.join("\n");
    expect(logged).not.toContain("access-TESTTOKEN");
    expect(logged).not.toContain("refresh-TESTTOKEN");
    expect(logged).not.toContain("device-TEST");

    const before = calls.length;
    await auth.ensureFresh();
    expect(calls.length).toBe(before);
  });

  it("asks for the subscriber scope only after Allow, and keeps the saved token when the new one drops a scope", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-oauth-allow-"));
    const tokens = new TokenStore(dir);
    const log = new Logger(null);
    let scopes = [...REQUIRED_SCOPES, "channel:read:subscriptions"];
    let denied = false;
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body instanceof URLSearchParams ? init.body.toString() : typeof init?.body === "string" ? init.body : "";
      if (url.endsWith("/device")) {
        calls.push(body);
        return json({
          device_code: "device-ALLOW",
          user_code: "ABCDEFGH",
          verification_uri: "https://www.twitch.tv/activate",
          expires_in: 1800,
          interval: 0,
        });
      }
      if (url.endsWith("/token")) {
        if (denied) return json({ status: 400, message: "The user denied access" }, 400);
        return json({ access_token: "access-ALLOWTOKEN", refresh_token: "refresh-ALLOWTOKEN", expires_in: 14000 });
      }
      return json({
        client_id: "client1234567890",
        login: "examplechannel",
        user_id: "4242",
        scopes,
        expires_in: 14000,
      });
    };
    const auth = new TwitchAuth({
      clientId: () => "client1234567890",
      tokens,
      log,
      fetchImpl,
      openBrowser: async () => undefined,
      onChange: () => undefined,
    });
    await auth.login({ subscriptions: true });
    expect(calls[0]).toContain("channel%3Aread%3Asubscriptions");
    expect(calls[0]).toContain("chat%3Aread");
    expect(tokens.current?.scopes).toContain("channel:read:subscriptions");
    expect(tokens.current?.scopes).toContain("chat:read");
    const saved = tokens.current?.accessToken;

    scopes = scopes.filter((scope) => scope !== "chat:read");
    await expect(auth.login({ subscriptions: true })).rejects.toThrow(/did not keep the permissions/);
    expect(tokens.current?.accessToken).toBe(saved);
    expect(tokens.current?.scopes).toContain("chat:read");

    denied = true;
    scopes = [...REQUIRED_SCOPES, "channel:read:subscriptions"];
    await expect(auth.login({ subscriptions: true })).rejects.toThrow(/denied/);
    expect(tokens.current?.accessToken).toBe(saved);
    expect(tokens.current?.scopes).toContain("chat:read");
  });
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
