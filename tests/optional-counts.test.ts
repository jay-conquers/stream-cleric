import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createYoutubeAuthRequest, YOUTUBE_OAUTH_SCOPE } from "../src/shared/platform/youtube-oauth";
import { missingScopes, REQUIRED_SCOPES } from "../src/shared/scopes";
import { countEditorNote } from "../src/renderer/components/OptionalCountPrompt";
import { ConfigGuard } from "../src/shared/config-guard";
import type { LiveFact } from "../src/shared/live-feed";
import {
  OPTIONAL_COUNT_MS,
  TWITCH_SUBS_ALLOW,
  TWITCH_SUBS_SCOPE,
  YOUTUBE_MEMBERS_ALLOW,
  YOUTUBE_MEMBERS_ERROR,
  YOUTUBE_MEMBERS_SCOPE,
  memberTotal,
  nextOptionalWait,
  optionalCountLog,
  optionalCountWanted,
  optionalFailuresClear,
  optionalLoginAllowed,
  subscriptionTotal,
  tokenSuperset,
  twitchDeviceScopes,
  youtubeAuthScopes,
  youtubeTokenAcceptable,
  type OptionalCountSettings,
} from "../src/shared/optional-counts";
import type { AuthState } from "../src/shared/types";
import { OptionalCountService, type OptionalCountDeps } from "../src/main/optional-count-service";

const SUBSCRIPTION = {
  total: 4,
  data: [{ user_id: "11111", user_login: "userloginname", user_name: "UserDisplayName" }],
  pagination: { cursor: "next-page" },
};

const MEMBERS = {
  pageInfo: { totalResults: 6, resultsPerPage: 1 },
  items: [{ snippet: { memberDetails: { channelId: "UCmembersecret000000001", displayName: "Member Name" } } }],
};

describe("optional counts", () => {
  it("keeps the every-login scopes unchanged", () => {
    expect(REQUIRED_SCOPES).not.toContain(TWITCH_SUBS_SCOPE);
    expect(YOUTUBE_OAUTH_SCOPE).toBe("https://www.googleapis.com/auth/youtube.force-ssl");
    expect(YOUTUBE_OAUTH_SCOPE).not.toContain("youtube.channel-memberships.creator");
    expect(missingScopes([...REQUIRED_SCOPES])).toEqual([]);
    expect(twitchDeviceScopes(false)).not.toContain(TWITCH_SUBS_SCOPE);
    expect(twitchDeviceScopes(true)).toContain(TWITCH_SUBS_SCOPE);
    expect(twitchDeviceScopes(true)).toContain("chat:read");
    expect(youtubeAuthScopes(false)).toBe(YOUTUBE_OAUTH_SCOPE);
    expect(youtubeAuthScopes(true)).toContain(YOUTUBE_OAUTH_SCOPE);
    expect(youtubeAuthScopes(true)).toContain(YOUTUBE_MEMBERS_SCOPE);
    const ordinary = createYoutubeAuthRequest({ clientId: "google-client", clientSecret: "secret" });
    expect(ordinary.url).toContain(encodeURIComponent(YOUTUBE_OAUTH_SCOPE));
    expect(ordinary.url).not.toContain("youtube.channel-memberships.creator");
    const allowed = createYoutubeAuthRequest(
      { clientId: "google-client", clientSecret: "secret" },
      undefined,
      undefined,
      youtubeAuthScopes(true),
    );
    expect(allowed.url).toContain("youtube.channel-memberships.creator");
    expect(allowed.url).toContain("youtube.force-ssl");
  });

  it("replaces a token only when the new one still has every saved scope", () => {
    expect(tokenSuperset(["chat:read", "chat:edit"], ["chat:read", "chat:edit", TWITCH_SUBS_SCOPE])).toBe(true);
    expect(tokenSuperset(["chat:read", "chat:edit"], ["chat:edit", TWITCH_SUBS_SCOPE])).toBe(false);
    expect(tokenSuperset([], [TWITCH_SUBS_SCOPE])).toBe(true);
    expect(youtubeTokenAcceptable([YOUTUBE_OAUTH_SCOPE], [YOUTUBE_OAUTH_SCOPE, YOUTUBE_MEMBERS_SCOPE])).toBe(true);
    expect(youtubeTokenAcceptable([YOUTUBE_OAUTH_SCOPE], [YOUTUBE_MEMBERS_SCOPE])).toBe(false);
    expect(youtubeTokenAcceptable([], [YOUTUBE_MEMBERS_SCOPE])).toBe(false);
    expect(youtubeTokenAcceptable([], [YOUTUBE_OAUTH_SCOPE, YOUTUBE_MEMBERS_SCOPE])).toBe(true);
  });

  it("does not start a login because a layout or a package lists the key", () => {
    const widgets = [{ settings: { label: "{twitch.subs|—}" } }, { settings: { goal: "members {youtube.members}" } }];
    expect(optionalCountWanted({ settingsOn: false, widgets, key: "twitch.subs" })).toBe(true);
    expect(optionalCountWanted({ settingsOn: false, widgets, key: "youtube.members" })).toBe(true);
    expect(optionalCountWanted({
      settingsOn: false,
      widgets: [],
      packagePermissions: [["live:twitch.subs"]],
      key: "twitch.subs",
    })).toBe(true);
    expect(optionalLoginAllowed({ clicked: false })).toBe(false);
    expect(optionalLoginAllowed({ clicked: true })).toBe(true);
    expect(countEditorNote({
      key: "twitch.subs",
      wanted: true,
      granted: false,
      notice: "none",
    })?.line).toBe(TWITCH_SUBS_ALLOW);
    expect(countEditorNote({
      key: "youtube.members",
      wanted: true,
      granted: true,
      notice: "error",
    })?.line).toBe(YOUTUBE_MEMBERS_ERROR);
    expect(countEditorNote({
      key: "twitch.subs",
      wanted: false,
      granted: false,
      notice: "none",
    })).toBeNull();
  });

  it("keeps only the totals and waits an hour unless YouTube refused", () => {
    expect(subscriptionTotal(SUBSCRIPTION)).toBe(4);
    expect(JSON.stringify(subscriptionTotal(SUBSCRIPTION))).not.toContain("11111");
    expect(JSON.stringify(optionalCountLog(4))).not.toContain("userloginname");
    expect(subscriptionTotal({ data: [{ user_id: "11111" }] })).toBeNull();
    expect(subscriptionTotal({ total: 0, data: [{ user_id: "11111" }] })).toBe(0);
    expect(memberTotal(MEMBERS)).toBe(6);
    expect(JSON.stringify(memberTotal(MEMBERS))).not.toContain("UCmembersecret000000001");
    expect(memberTotal({ items: [{ snippet: { memberDetails: { channelId: "UCmembersecret000000001" } } }] })).toBeNull();
    expect(memberTotal({ pageInfo: { totalResults: 0 }, items: [{ snippet: {} }] })).toBe(0);
    expect(nextOptionalWait(false)).toBe(OPTIONAL_COUNT_MS);
    expect(nextOptionalWait(true)).toBeNull();
    expect(OPTIONAL_COUNT_MS).toBe(60 * 60 * 1000);
    expect(optionalFailuresClear(2)).toBe(false);
    expect(optionalFailuresClear(3)).toBe(true);
  });

  it("does not start Allow from startup, a normal login, or a package confirm screen", () => {
    const app = fs.readFileSync("src/renderer/App.tsx", "utf8");
    const prompt = app.slice(app.indexOf("async function promptPlatformLogins"), app.indexOf("async function allowOptionalCount"));
    expect(prompt).not.toContain("allowOptionalCount");
    expect(prompt).toContain("loginFlow");
    expect(prompt).toContain("youtubeConnect");
    const runtime = fs.readFileSync("src/main/runtime.ts", "utf8");
    const start = runtime.slice(runtime.indexOf("async start("), runtime.indexOf("overlayLayoutState"));
    expect(start).not.toContain("allowOptionalCount");
    const chat = fs.readFileSync("src/main/runtime-chat.ts", "utf8");
    const sync = chat.slice(chat.indexOf("protected syncOptionalCounts"), chat.indexOf("protected resetYoutubeMembersRefusal"));
    expect(sync).toContain("optionalCounts.sync()");
    expect(sync).not.toContain("auth.login");
    expect(sync).not.toContain("allowMembers");
    expect(sync).not.toContain("connectDesk");
    const service = fs.readFileSync("src/main/optional-count-service.ts", "utf8");
    const body = service.slice(service.indexOf("sync(): void"), service.indexOf("resetYoutubeRefusal(): void"));
    expect(body).not.toContain("auth.login");
    expect(body).not.toContain("allowMembers");
    expect(body).not.toContain("connectDesk");
    expect(body).not.toContain(".login(");
    const confirm = fs.readFileSync("src/renderer/components/OverlayPackageConfirm.tsx", "utf8");
    expect(confirm).not.toContain("allowOptionalCount");
    expect(confirm).not.toContain(TWITCH_SUBS_ALLOW);
    expect(confirm).not.toContain(YOUTUBE_MEMBERS_ALLOW);
    for (const file of ["src/main/widget-host.ts", "src/main/widget-packages.ts", "src/shared/live-package.ts"]) {
      const text = fs.readFileSync(file, "utf8");
      expect(text, file).not.toContain("allowOptionalCount");
      expect(text, file).not.toContain("auth.login");
    }
    const index = fs.readFileSync("src/main/index.ts", "utf8");
    expect(index).not.toContain("allowOptionalCount");
    const accounts = fs.readFileSync("src/main/ipc/accounts.ts", "utf8");
    expect(accounts.match(/allowOptionalCount/g)).toHaveLength(1);
  });
});

describe("optional count service", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays quiet until a count is on and the token already has the scope", async () => {
    const box = harness();
    box.service.sync();
    await flush();
    expect(box.subscriberTotal).not.toHaveBeenCalled();
    expect(box.channelMembers).not.toHaveBeenCalled();
    expect(box.facts).toEqual([]);

    box.counts.twitchSubs = true;
    box.service.sync();
    await flush();
    expect(box.subscriberTotal).not.toHaveBeenCalled();

    box.auth = signedIn([TWITCH_SUBS_SCOPE]);
    box.twitchOn = false;
    box.service.sync();
    await flush();
    expect(box.subscriberTotal).not.toHaveBeenCalled();
  });

  it("reads the subscriber total once an hour and drops a result from a stopped poll", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const box = harness();
    box.counts.twitchSubs = true;
    box.auth = signedIn([TWITCH_SUBS_SCOPE]);
    let release: (read: { kind: "ok"; count: number }) => void = () => undefined;
    box.subscriberTotal.mockImplementation(() => new Promise((resolve) => {
      release = resolve;
    }));
    box.service.sync();
    await flush();
    expect(box.subscriberTotal).toHaveBeenCalledTimes(1);
    expect(box.subscriberTotal).toHaveBeenCalledWith("42");

    box.counts.twitchSubs = false;
    box.service.sync();
    release({ kind: "ok", count: 9 });
    await flush();
    expect(box.facts).toEqual([{ type: "twitch-subs", clear: true }]);

    box.counts.twitchSubs = true;
    box.subscriberTotal.mockResolvedValue({ kind: "ok", count: 4 });
    box.service.sync();
    await flush();
    expect(box.facts).toContainEqual({ type: "twitch-subs", count: 4 });
    const calls = box.subscriberTotal.mock.calls.length;
    await vi.advanceTimersByTimeAsync(OPTIONAL_COUNT_MS);
    await flush();
    expect(box.subscriberTotal.mock.calls.length).toBe(calls + 1);
    expect(JSON.stringify(box.logLines)).not.toContain("caster");
    expect(JSON.stringify(box.logLines)).toContain("4");
  });

  it("stops after a YouTube refusal and tries once more after Allow clears it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const box = harness();
    box.counts.youtubeMembers = true;
    box.youtubeScopes = [YOUTUBE_MEMBERS_SCOPE];
    box.channelMembers.mockResolvedValue({ status: "refused" });
    box.service.sync();
    await flush();
    expect(box.channelMembers).toHaveBeenCalledTimes(1);
    expect(box.facts).toContainEqual({ type: "youtube-members", clear: true });
    expect(box.service.notices().youtube).toBe("error");

    await vi.advanceTimersByTimeAsync(OPTIONAL_COUNT_MS);
    await flush();
    expect(box.channelMembers).toHaveBeenCalledTimes(1);

    box.service.resetYoutubeRefusal();
    expect(box.service.notices().youtube).toBe("error");
    box.channelMembers.mockResolvedValue({ status: "ok", count: 6 });
    box.service.sync();
    await flush();
    expect(box.channelMembers).toHaveBeenCalledTimes(2);
    expect(box.facts).toContainEqual({ type: "youtube-members", count: 6 });
    expect(box.service.notices().youtube).toBe("none");
  });

  it("clears a stale subscriber count on the third failed read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const box = harness();
    box.counts.twitchSubs = true;
    box.auth = signedIn([TWITCH_SUBS_SCOPE]);
    box.subscriberTotal.mockResolvedValue({ kind: "retry" });
    box.service.sync();
    await flush();
    expect(box.service.notices().twitch).toBe("stale");
    await vi.advanceTimersByTimeAsync(OPTIONAL_COUNT_MS);
    await flush();
    expect(box.service.notices().twitch).toBe("stale");
    expect(box.facts.some((fact) => fact.type === "twitch-subs" && "clear" in fact)).toBe(false);
    await vi.advanceTimersByTimeAsync(OPTIONAL_COUNT_MS);
    await flush();
    expect(box.subscriberTotal).toHaveBeenCalledTimes(3);
    expect(box.facts).toContainEqual({ type: "twitch-subs", clear: true });
    expect(box.service.notices().twitch).toBe("none");
  });
});

function signedIn(scopes: string[]): AuthState {
  return { loggedIn: true, login: "caster", userId: "42", scopes, missingScopes: [], clientIdSet: true };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-counts-"));
  const counts: OptionalCountSettings = { twitchSubs: false, youtubeMembers: false };
  const facts: LiveFact[] = [];
  const logLines: unknown[] = [];
  let auth = signedIn([]);
  let twitchOn = true;
  let youtubeScopes: string[] = [];
  const subscriberTotal = vi.fn<OptionalCountDeps["subscriberTotal"]>();
  const channelMembers = vi.fn<OptionalCountDeps["channelMembers"]>();
  const service = new OptionalCountService({
    counts: () => counts,
    twitchOn: () => twitchOn,
    youtubeOn: () => true,
    auth: () => auth,
    youtubeScopes: () => youtubeScopes,
    subscriberTotal,
    channelMembers,
    configDir: () => dir,
    files: new ConfigGuard(),
    pushLive: (fact) => facts.push(fact),
    emitNotices: () => undefined,
    log: {
      info: (_message, extra) => logLines.push(extra),
      error: (_message, extra) => logLines.push(extra),
    },
  });
  return {
    service,
    counts,
    facts,
    logLines,
    subscriberTotal,
    channelMembers,
    get auth() { return auth; },
    set auth(value: AuthState) { auth = value; },
    get twitchOn() { return twitchOn; },
    set twitchOn(value: boolean) { twitchOn = value; },
    get youtubeScopes() { return youtubeScopes; },
    set youtubeScopes(value: string[]) { youtubeScopes = value; },
  };
}
