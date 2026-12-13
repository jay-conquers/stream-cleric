import { describe, expect, it } from "vitest";
import { TwitchSession, type TwitchSessionDeps } from "../packages/bot/src/platform/twitch-session";
import type { BotTokens } from "../packages/bot/src/store";
import { json, settle, until } from "./helpers/fetch-router";

interface Gate {
  promise: Promise<void>;
  release: () => void;
}

function gate(): Gate {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/**
 * A TwitchSession wired to a fake device flow. The device endpoint hands
 * out dev-A, dev-B, … in order; each device code's token poll can be held
 * at a gate, and validate can be held too.
 */
function harness() {
  const saves: BotTokens[] = [];
  const statuses: (string | null)[] = [];
  let opens = 0;
  let validateCalls = 0;
  let deviceCalls = 0;
  const pollGates = new Map<string, Gate>();
  const pollStarted = new Set<string>();
  let validateGate: Gate | null = null;

  const fetchImpl: typeof fetch = async (url, init) => {
    const where = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (where === "https://id.twitch.tv/oauth2/device") {
      deviceCalls += 1;
      const code = `dev-${String.fromCharCode(64 + deviceCalls)}`;
      return json({ device_code: code, user_code: `CODE-${code}`, verification_uri: "https://www.twitch.tv/activate", expires_in: 1800, interval: 0 });
    }
    if (where === "https://id.twitch.tv/oauth2/token") {
      const body = init?.body;
      const deviceCode = (body instanceof URLSearchParams ? body.get("device_code") : typeof body === "string" ? new URLSearchParams(body).get("device_code") : null) ?? "";
      pollStarted.add(deviceCode);
      const hold = pollGates.get(deviceCode);
      if (hold) await hold.promise;
      return json({ access_token: `access-${deviceCode}`, refresh_token: `refresh-${deviceCode}`, expires_in: 3600 });
    }
    return json({}, 500);
  };

  const deps: TwitchSessionDeps = {
    helix: {} as TwitchSessionDeps["helix"],
    clientId: () => "client",
    fetchImpl: () => fetchImpl,
    session: () => null,
    botAccount: () => null,
    accountMode: () => "bot",
    broadcasterId: () => "",
    channelLogin: () => "examplechannel",
    statusOverride: () => null,
    setStatus: (status) => statuses.push(status),
    saveBotTokens: (tokens) => {
      saves.push(tokens);
    },
    clearBotTokens: () => undefined,
    validate: async () => {
      validateCalls += 1;
      if (validateGate) await validateGate.promise;
      return { login: "clericbot", userId: "7", scopes: ["user:bot"] };
    },
    shoutout: () => ({ template: "", helix: false, audience: "everyone" as never }),
    log: () => undefined,
    pushLog: () => undefined,
    productName: () => "Stream Cleric",
    stopped: () => false,
    open: async () => {
      opens += 1;
    },
    disconnect: async () => undefined,
    setStreamLive: () => undefined,
    liveKnown: () => false,
  };

  return {
    session: new TwitchSession(deps),
    saves,
    statuses,
    opens: () => opens,
    validateCalls: () => validateCalls,
    holdPoll: (deviceCode: string) => pollGates.set(deviceCode, gate()),
    releasePoll: (deviceCode: string) => pollGates.get(deviceCode)?.release(),
    pollStarted: (deviceCode: string) => pollStarted.has(deviceCode),
    holdValidate: () => {
      validateGate = gate();
    },
    releaseValidate: () => validateGate?.release(),
  };
}

describe("Twitch bot device login cancellation", () => {
  it("saves no tokens and opens no socket when cancelled while the device poll is in flight", async () => {
    const h = harness();
    h.holdPoll("dev-A");
    await h.session.startLogin();
    await until(() => h.pollStarted("dev-A"));
    h.session.cancelLogin();
    h.releasePoll("dev-A");
    await settle(50);
    expect(h.validateCalls()).toBe(0);
    expect(h.saves).toEqual([]);
    expect(h.opens()).toBe(0);
  });

  it("saves no tokens when cancelled while validation is in flight", async () => {
    const h = harness();
    h.holdValidate();
    await h.session.startLogin();
    await until(() => h.validateCalls() === 1);
    h.session.cancelLogin();
    h.releaseValidate();
    await settle(50);
    expect(h.saves).toEqual([]);
    expect(h.opens()).toBe(0);
  });

  it("completes the login when nothing is cancelled", async () => {
    const h = harness();
    await h.session.startLogin();
    await until(() => h.opens() === 1);
    expect(h.saves).toHaveLength(1);
    expect(h.saves[0]).toMatchObject({ accessToken: "access-dev-A", refreshToken: "refresh-dev-A", login: "clericbot", userId: "7" });
    expect(h.session.loginPrompt()).toBeNull();
  });

  it("a cancelled flow finishing late does not disarm the newer login", async () => {
    const h = harness();
    h.holdPoll("dev-A");
    h.holdPoll("dev-B");

    await h.session.startLogin();
    await until(() => h.pollStarted("dev-A"));
    h.session.cancelLogin();

    await h.session.startLogin();
    await until(() => h.pollStarted("dev-B"));
    expect(h.session.loginPrompt()?.userCode).toBe("CODE-dev-B");

    // The old flow now resolves with a perfectly good token. It must save
    // nothing, and its finally must leave the new flow's controller alone.
    h.releasePoll("dev-A");
    await settle(50);
    expect(h.saves).toEqual([]);
    expect(h.opens()).toBe(0);
    expect(h.session.loginPrompt()?.userCode).toBe("CODE-dev-B");

    // Cancelling the new flow still works: its poll resolves and nothing saves.
    h.session.cancelLogin();
    h.releasePoll("dev-B");
    await settle(50);
    expect(h.saves).toEqual([]);
    expect(h.opens()).toBe(0);
  });
});
