import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cronEveryMinutes, previewImport, previewTwitchRewards } from "../packages/bot/src/import-preview";
import { buildCanonicalExport } from "../packages/bot/src/bot-export";
import { defaultBotFile } from "../packages/bot/src/model";
import { importStreamElements } from "../packages/bot/src/se";
import { BotService } from "../packages/bot/src/service";
import { BotStore } from "../packages/bot/src/store";
import { startHttp } from "../packages/bot/src/http";
import { credentialKind, fetchAccountImport, previewTwitchLogin } from "../src/main/import-sources";
import firebot from "./fixtures/firebot-channel-rewards.json";
import streamelements from "./fixtures/streamelements-bot.json";

const nightbot = {
  _total: 3,
  status: 200,
  commands: [
    { _id: "abc", name: "!testing", message: "hello $(user)", coolDown: 30, count: 4, userLevel: "everyone" },
    { name: "!commands", coolDown: 5, enabled: true, userLevel: "everyone", _name: "commands" },
    { _id: "reg", name: "!regulars", message: "regulars are $(channel)", coolDown: 5, userLevel: "regular" },
  ],
  timers: [
    { _id: "timer-1", name: "Socials", message: "Follow", interval: "*/15 * * * *", lines: 2, enabled: true },
    { _id: "timer-2", name: "Hourly", message: "Still here", interval: "0 * * * *", lines: 1, enabled: true },
  ],
};

// Shapes mirror the Nightbot API reference (api-docs.nightbot.tv): regulars
// and spam_protection return the documented fields only.
const nightbotRegulars = {
  _total: 2,
  status: 200,
  regulars: [
    { _id: "r1", name: "test_user", displayName: "Test_User", provider: "twitch", providerId: "96837452" },
    { _id: "r2", name: "ACE", displayName: "Ace", provider: "twitch", providerId: "123" },
  ],
};

const nightbotSpam = {
  status: 200,
  filters: [
    { enabled: true, length: 600, blacklist: "badword\nbad phrase", message: "", silent: false, exemptUserLevel: "subscriber", _type: "blacklist", _name: "Blacklist Words/Phrases" },
    { enabled: true, length: 300, limit: 2, message: "", silent: false, exemptUserLevel: "everyone", _type: "links", _name: "Links" },
    { enabled: true, length: 120, limit: 80, message: "", silent: false, exemptUserLevel: "everyone", _type: "caps", _name: "Excessive Caps" },
    { enabled: true, length: 60, limit: 70, message: "", silent: false, exemptUserLevel: "everyone", _type: "symbols", _name: "Excessive Symbols" },
    { enabled: false, length: 0, limit: 15, message: "", silent: false, exemptUserLevel: "everyone", _type: "emotes", _name: "Excessive Emotes" },
    { enabled: false, length: 0, limit: 3, message: "", silent: false, exemptUserLevel: "everyone", _type: "repetition", _name: "Repetition" },
  ],
};

// Mirrors the StreamElements bot filters response: botFilters carries one key
// per filter with timeout.length and settings thresholds, and banned phrases
// live in the top-level banphrases array of groups.
const streamelementsFilters = {
  botFilters: {
    caps: { enabled: true, exclude: 300, timeout: { length: 30 }, settings: { limit: 30, min: 10, percent: 50 } },
    links: { enabled: true, exclude: 250, timeout: { length: 120 }, whitelist: [], blacklist: [] },
    banphrases: { enabled: true },
    emotes: { enabled: false, exclude: 250, timeout: { length: 30 }, settings: { limit: 15 } },
    symbols: { enabled: true, exclude: 300, timeout: { length: 15 }, settings: { limit: 25, min: 10, percent: 50 } },
    paragraph: { enabled: false, exclude: 300, timeout: { length: 30 }, settings: { limit: 140 } },
  },
  banphrases: [
    { name: "Group", timeoutLength: 300, enabled: true, phrases: [{ type: "text", phrase: "bannedword" }, { type: "text", phrase: "banned phrase" }] },
    { name: "Delete group", timeoutLength: 0, enabled: true, phrases: [{ type: "text", phrase: "deleteme" }] },
  ],
};

describe("import preview", () => {
  it("maps Nightbot commands and every-N-minute timers, and skips the rest", () => {
    const preview = previewImport(nightbot);
    expect(preview.source).toBe("nightbot");
    expect(preview.commands.map((command) => command.name)).toEqual(["testing", "regulars"]);
    expect(preview.commands[0]).toMatchObject({ response: "hello $(user)", level: "everyone", cooldownSec: 30, count: 4, platforms: "twitch" });
    expect(preview.commands[1]).toMatchObject({ level: "everyone" });
    expect(preview.timers).toHaveLength(1);
    expect(preview.timers[0]).toMatchObject({ name: "Socials", mode: "live", intervalSec: 900, minChatLines: 2 });
    expect(preview.skipped.some((line) => line.includes("built-in"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("0 * * * *"))).toBe(true);
    expect(preview.notes.some((line) => line.includes("regular"))).toBe(true);
    expect(preview.notes.some((line) => line.includes("per 5 minutes"))).toBe(true);
    expect(preview.notes.some((line) => line.includes("$(channel)"))).toBe(true);
    expect(cronEveryMinutes("*/5 * * * *")).toBe(300);
    expect(cronEveryMinutes("0 * * * *")).toBeNull();
  });

  it("keeps StreamElements commands and timers on the existing mapper", () => {
    const preview = previewImport(streamelements);
    const direct = importStreamElements(streamelements, streamelements);
    expect(preview.source).toBe("streamelements");
    expect(preview.commands.map((command) => command.name)).toEqual(direct.commands.map((command) => command.name));
    expect(preview.timers.map((timer) => timer.name)).toEqual(direct.timers.map((timer) => timer.name));
    expect(JSON.stringify(preview)).not.toContain("hidden");
  });

  it("keeps a Stream Cleric command's level and cooldown", () => {
    const preview = previewImport({ commands: [{ name: "so", response: "Go see {user}", cooldownSec: 12, level: "mod" }] });
    expect(preview.source).toBe("stream-cleric");
    expect(preview.commands[0]).toMatchObject({ name: "so", response: "Go see {user}", cooldownSec: 12, level: "mod" });
  });

  it("copies Firebot files and reads a Helix reward list without treating it as Firebot", () => {
    const effects = previewImport(firebot);
    expect(effects.source).toBe("firebot");
    expect(effects.effects.map((item) => item.title)).toEqual(["Video reward", "Rip", "Already mapped"]);
    expect(effects.twitchRewards).toEqual([]);
    const helix = previewImport({
      data: [{ id: "reward-1", broadcaster_id: "7", title: "Hydrate", cost: 100, is_enabled: true, prompt: "drink" }],
    });
    expect(helix.source).toBe("twitch");
    expect(helix.effects).toEqual([]);
    expect(helix.twitchRewards).toEqual([{ id: "reward-1", title: "Hydrate", cost: 100, enabled: true }]);
    expect(helix.notes.some((line) => line.includes("does not include sound"))).toBe(true);
    expect(previewTwitchRewards([])).toMatchObject({ source: "none", twitchRewards: [] });
  });

  it("ignores a token inside JSON and refuses a raw token in the JSON box", () => {
    const secret = "jwt-SECRET-not-real";
    const preview = previewImport({ jwt: secret, commands: [{ name: "so", response: "hello" }] });
    expect(JSON.stringify(preview)).not.toContain(secret);
    expect(preview.notes.some((line) => line.includes("was not saved"))).toBe(true);
    expect(preview.commands[0]?.response).toBe("hello");
    const raw = previewImport(`header.payload.${secret}`);
    expect(JSON.stringify(raw)).not.toContain(secret);
    expect(raw.commands).toEqual([]);
  });

  it("does not replace a command that is already saved", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-import-add-"));
    const service = new BotService(new BotStore(dir), {
      clientId: () => "client",
      log: () => undefined,
    });
    await service.importJson({ commands: [{ name: "so", response: "keep me" }], timers: [] });
    const first = await service.addImported({
      commands: [
        { name: "so", response: "replace me" },
        { name: "new", response: "fresh" },
      ],
      timers: [{ name: "plug", message: "hello", intervalSec: 600 }],
    });
    expect(first).toMatchObject({ commandsAdded: 1, timersAdded: 1 });
    expect(first.skipped).toEqual(["Command !so is already saved."]);
    const saved = service.snapshot(0);
    expect(saved.commands.find((command) => command.name === "so")?.response).toBe("keep me");
    expect(saved.commands.map((command) => command.name).sort()).toEqual(["new", "so"]);
    const second = await service.addImported({ commands: [{ name: "new", response: "again" }], timers: [] });
    expect(second.commandsAdded).toBe(0);
    expect(service.snapshot(0).commands.find((command) => command.name === "new")?.response).toBe("fresh");
  });

  it("reads Nightbot and StreamElements once and does not keep the token", async () => {
    const token = "nightbot-TOKEN-not-real-value";
    const jwtSecret = "se-SECRET-not-real";
    const channel = "a".repeat(24);
    const payload = Buffer.from(JSON.stringify({ channel })).toString("base64url");
    const jwt = `header.${payload}.${jwtSecret}`;
    const seen: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      seen.push(url);
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${url.includes("nightbot") ? token : jwt}`);
      expect(init?.redirect).toBe("manual");
      if (url.endsWith("/commands")) return Response.json(nightbot);
      if (url.endsWith("/timers")) return Response.json({ timers: nightbot.timers });
      if (url.endsWith("/regulars")) return Response.json({ regulars: [] });
      if (url.endsWith("/spam_protection")) return Response.json({ filters: [] });
      if (url.endsWith(`/commands/${channel}`)) return Response.json(streamelements.commands);
      if (url.endsWith(`/timers/${channel}`)) return Response.json(streamelements.timers);
      if (url.endsWith(`/filters/${channel}`)) return Response.json({});
      return new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } });
    };
    const imported = await fetchAccountImport(token, fetchImpl);
    expect(imported.commands.map((command) => command.name)).toEqual(["testing", "regulars"]);
    expect(JSON.stringify(imported)).not.toContain(token);
    expect(seen.some((url) => url.startsWith("https://api.nightbot.tv/"))).toBe(true);
    await expect(fetchAccountImport(token, async () => new Response("no", { status: 401 }))).rejects.toThrow(/not saved/);
    await expect(fetchAccountImport(token, async () => new Response(null, { status: 302 }))).rejects.toThrow(/redirect/);
    const se = await fetchAccountImport(jwt, fetchImpl);
    expect(se.source).toBe("streamelements");
    expect(JSON.stringify(se)).not.toContain(jwtSecret);
    expect(seen.some((url) => url.includes("/channels/me"))).toBe(false);
    expect(credentialKind(jwt)).toBe("jwt");
    expect(credentialKind(token)).toBe("token");
    expect(credentialKind("short")).toBe("no");
  });

  it("maps Nightbot regulars and spam protection, and names unmapped filters", async () => {
    const token = "nightbot-token-not-real-value";
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/commands")) return Response.json(nightbot);
      if (url.endsWith("/timers")) return Response.json({ timers: nightbot.timers });
      if (url.endsWith("/regulars")) return Response.json(nightbotRegulars);
      if (url.endsWith("/spam_protection")) return Response.json(nightbotSpam);
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(token, fetchImpl);
    expect(preview.source).toBe("nightbot");
    expect(preview.regulars).toEqual(["test_user", "ace"]);
    expect(preview.filters).not.toBeNull();
    expect(preview.filters?.blacklist).toEqual([
      { word: "badword", action: "timeout", timeoutSec: 600 },
      { word: "bad phrase", action: "timeout", timeoutSec: 600 },
    ]);
    expect(preview.filters?.links).toMatchObject({ enabled: true, action: "timeout", timeoutSec: 300, exemptRegulars: true });
    expect(preview.filters?.caps).toMatchObject({ enabled: true, maxPercent: 80, action: "timeout", timeoutSec: 120, exemptRegulars: true });
    expect(preview.filters?.symbols).toMatchObject({ enabled: true, maxPercent: 70, action: "timeout", timeoutSec: 60, exemptRegulars: true });
    expect(preview.skipped.some((line) => line.includes("Excessive Emotes"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("Repetition"))).toBe(true);
    expect(preview.notes.some((line) => line.includes("built-in commands"))).toBe(true);
    expect(JSON.stringify(preview)).not.toContain(token);
  });

  it("degrades per-section when Nightbot scopes are missing", async () => {
    const token = "nightbot-token-not-real-value";
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/commands")) return Response.json(nightbot);
      if (url.endsWith("/timers")) return Response.json({ timers: nightbot.timers });
      if (url.endsWith("/regulars")) return new Response(null, { status: 403 });
      if (url.endsWith("/spam_protection")) return new Response(null, { status: 403 });
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(token, fetchImpl);
    expect(preview.commands.length).toBeGreaterThan(0);
    expect(preview.regulars).toEqual([]);
    expect(preview.filters).toBeNull();
    expect(preview.notes.some((line) => line.includes("regulars scope"))).toBe(true);
    expect(preview.notes.some((line) => line.includes("spam_protection scope"))).toBe(true);
  });

  it("never keeps the token even when the account echoes it in a regular or filter word", async () => {
    const token = "nightbot-token-not-real-value";
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/commands")) return Response.json({ commands: [{ name: "!test", message: "hi", coolDown: 5, userLevel: "everyone" }] });
      if (url.endsWith("/timers")) return Response.json({ timers: [] });
      if (url.endsWith("/regulars")) return Response.json({ regulars: [{ name: token }, { name: "safe" }] });
      if (url.endsWith("/spam_protection")) return Response.json({ filters: [{ enabled: true, length: 0, blacklist: token, _type: "blacklist", _name: "Blacklist" }] });
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(token, fetchImpl);
    expect(preview.regulars).toEqual(["safe"]);
    expect(preview.filters?.blacklist).toEqual([]);
    expect(JSON.stringify(preview)).not.toContain(token);
  });

  it("drops a mixed-case token echoed back as a Nightbot regular", async () => {
    const token = "NightbotMixedCaseToken123";
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/commands")) return Response.json({ commands: [{ name: "!test", message: "hi", coolDown: 5, userLevel: "everyone" }] });
      if (url.endsWith("/timers")) return Response.json({ timers: [] });
      if (url.endsWith("/regulars")) return Response.json({ regulars: [{ name: token }, { name: "safe" }] });
      if (url.endsWith("/spam_protection")) return Response.json({ filters: [] });
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(token, fetchImpl);
    expect(preview.regulars).toEqual(["safe"]);
    expect(JSON.stringify(preview)).not.toContain(token.toLowerCase());
  });

  it("drops a timer whose name is the token", async () => {
    const token = "nightbot-token-not-real-value";
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/commands")) return Response.json(nightbot);
      if (url.endsWith("/timers")) return Response.json({ timers: [{ _id: "t1", name: token, message: "hi", interval: "*/5 * * * *", lines: 2, enabled: true }] });
      if (url.endsWith("/regulars")) return Response.json({ regulars: [] });
      if (url.endsWith("/spam_protection")) return Response.json({ filters: [] });
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(token, fetchImpl);
    expect(preview.timers).toEqual([]);
    expect(JSON.stringify(preview)).not.toContain(token);
  });

  it("leaves filters null when Nightbot spam protection carries only unmappable types", async () => {
    const token = "nightbot-token-not-real-value";
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/commands")) return Response.json(nightbot);
      if (url.endsWith("/timers")) return Response.json({ timers: nightbot.timers });
      if (url.endsWith("/regulars")) return Response.json({ regulars: [] });
      if (url.endsWith("/spam_protection")) {
        return Response.json({
          filters: [
            { enabled: false, length: 0, limit: 15, _type: "emotes", _name: "Excessive Emotes" },
            { enabled: false, length: 0, limit: 3, _type: "repetition", _name: "Repetition" },
          ],
        });
      }
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(token, fetchImpl);
    expect(preview.filters).toBeNull();
    expect(preview.skipped.some((line) => line.includes("Excessive Emotes"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("Repetition"))).toBe(true);
  });

  it("maps StreamElements filters and names unmapped filters", async () => {
    const jwtSecret = "se-SECRET-not-real";
    const channel = "a".repeat(24);
    const payload = Buffer.from(JSON.stringify({ channel })).toString("base64url");
    const jwt = `header.${payload}.${jwtSecret}`;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith(`/commands/${channel}`)) return Response.json(streamelements.commands);
      if (url.endsWith(`/timers/${channel}`)) return Response.json(streamelements.timers);
      if (url.endsWith(`/filters/${channel}`)) return Response.json(streamelementsFilters);
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(jwt, fetchImpl);
    expect(preview.source).toBe("streamelements");
    expect(preview.filters).not.toBeNull();
    expect(preview.filters?.caps).toMatchObject({ enabled: true, minLength: 10, maxPercent: 50, action: "timeout", timeoutSec: 30 });
    expect(preview.filters?.links).toMatchObject({ enabled: true, action: "timeout", timeoutSec: 120 });
    expect(preview.filters?.symbols).toMatchObject({ enabled: true, minLength: 10, maxPercent: 50, action: "timeout", timeoutSec: 15 });
    expect(preview.filters?.blacklist).toEqual([
      { word: "bannedword", action: "timeout", timeoutSec: 300 },
      { word: "banned phrase", action: "timeout", timeoutSec: 300 },
      { word: "deleteme", action: "delete", timeoutSec: 60 },
    ]);
    expect(preview.skipped.some((line) => line.includes("emotes"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("paragraph"))).toBe(true);
    expect(JSON.stringify(preview)).not.toContain(jwtSecret);
  });

  it("degrades to a note when StreamElements filters are unavailable", async () => {
    const jwtSecret = "se-SECRET-not-real";
    const channel = "a".repeat(24);
    const payload = Buffer.from(JSON.stringify({ channel })).toString("base64url");
    const jwt = `header.${payload}.${jwtSecret}`;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith(`/commands/${channel}`)) return Response.json(streamelements.commands);
      if (url.endsWith(`/timers/${channel}`)) return Response.json(streamelements.timers);
      if (url.endsWith(`/filters/${channel}`)) return new Response(null, { status: 500 });
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(jwt, fetchImpl);
    expect(preview.commands.length).toBeGreaterThan(0);
    expect(preview.filters).toBeNull();
    expect(preview.notes.some((line) => line.includes("filters"))).toBe(true);
  });

  it("leaves filters null when StreamElements filters carry only unmappable keys", async () => {
    const jwtSecret = "se-SECRET-not-real";
    const channel = "a".repeat(24);
    const payload = Buffer.from(JSON.stringify({ channel })).toString("base64url");
    const jwt = `header.${payload}.${jwtSecret}`;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith(`/commands/${channel}`)) return Response.json(streamelements.commands);
      if (url.endsWith(`/timers/${channel}`)) return Response.json(streamelements.timers);
      if (url.endsWith(`/filters/${channel}`)) {
        return Response.json({
          botFilters: {
            emotes: { enabled: false, timeout: { length: 30 }, settings: { limit: 15 } },
            paragraph: { enabled: false, timeout: { length: 30 }, settings: { limit: 140 } },
          },
          banphrases: [],
        });
      }
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(jwt, fetchImpl);
    expect(preview.filters).toBeNull();
    expect(preview.skipped.some((line) => line.includes("emotes"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("paragraph"))).toBe(true);
  });

  it("drops a >40-char JWT echoed back as a blacklist phrase", async () => {
    const jwtSecret = "se-SECRET-not-real-value-that-is-long-enough";
    const channel = "a".repeat(24);
    const payload = Buffer.from(JSON.stringify({ channel })).toString("base64url");
    const jwt = `header.${payload}.${jwtSecret}`;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith(`/commands/${channel}`)) return Response.json(streamelements.commands);
      if (url.endsWith(`/timers/${channel}`)) return Response.json(streamelements.timers);
      if (url.endsWith(`/filters/${channel}`)) {
        return Response.json({
          botFilters: {},
          banphrases: [{ name: "Group", timeoutLength: 0, enabled: true, phrases: [{ type: "text", phrase: jwt }] }],
        });
      }
      return new Response(null, { status: 404 });
    };
    const preview = await fetchAccountImport(jwt, fetchImpl);
    expect(preview.filters?.blacklist).toEqual([]);
    expect(JSON.stringify(preview)).not.toContain(jwt.toLowerCase().slice(0, 40));
  });

  it("does not call Twitch when both reward scopes are missing", async () => {
    let calls = 0;
    const missing = await previewTwitchLogin(
      { loggedIn: true, userId: "7", missingScopes: ["channel:read:redemptions", "channel:manage:redemptions"] },
      () => {
        calls += 1;
        return Promise.resolve([]);
      },
    );
    expect(calls).toBe(0);
    expect(missing.needsReconnect).toBe(true);
    expect(missing.notes[0]).toMatch(/Reconnect Twitch/);
    const listed = await previewTwitchLogin(
      { loggedIn: true, userId: "7", missingScopes: ["channel:read:redemptions"] },
      async () => [{ id: "reward-1", title: "Hydrate", cost: 50, enabled: true }],
    );
    expect(listed.twitchRewards).toEqual([{ id: "reward-1", title: "Hydrate", cost: 50, enabled: true }]);
    expect(listed.notes.some((line) => line.includes("channel:read:redemptions is missing"))).toBe(true);
    const loggedOut = await previewTwitchLogin({ loggedIn: false, userId: null, missingScopes: [] }, () => {
      calls += 1;
      return Promise.resolve([]);
    });
    expect(calls).toBe(0);
    expect(loggedOut.needsReconnect).toBe(false);
    const affiliate = await previewTwitchLogin({ loggedIn: true, userId: "7", missingScopes: [] }, () => {
      throw new Error("Twitch returned HTTP 403.");
    });
    expect(affiliate.needsReconnect).toBe(false);
    expect(affiliate.notes[0]).toMatch(/affiliate/);
  });

  it("adds imported commands through the bot API without returning the token", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-import-http-"));
    const service = new BotService(new BotStore(dir), { clientId: () => "client", log: () => undefined });
    await service.importJson({ commands: [{ name: "so", response: "keep me" }], timers: [] });
    const httpServer = await startHttp(service, { host: "127.0.0.1", port: 0, clientId: () => "client" });
    try {
      const response = await fetch(`http://127.0.0.1:${httpServer.port}/api/import/add`, {
        method: "POST",
        headers: { Authorization: `Bearer ${service.apiKey()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ commands: [{ name: "so", response: "nope" }, { name: "fresh", response: "ok" }] }),
      });
      const body = (await response.json()) as { commandsAdded: number };
      expect(response.ok).toBe(true);
      expect(body.commandsAdded).toBe(1);
      expect(JSON.stringify(body)).not.toContain("nope");
      expect(service.snapshot(0).commands.find((command) => command.name === "so")?.response).toBe("keep me");
    } finally {
      await httpServer.close();
    }
  });

  it("does not read a Firebot folder from the redeem engine", () => {
    const source = fs.readFileSync(path.join("src", "main", "redeems", "engine.ts"), "utf8");
    expect(source).not.toContain("firebotRewardsFile");
    expect(source).not.toContain("autoImportFirebot");
  });

  it("reads a canonical export at full fidelity", () => {
    const preview = previewImport({
      format: "stream-cleric-bot",
      version: 1,
      source: "Stream Cleric",
      exportedAt: "2026-12-25T18:40:00.000Z",
      commands: [{ id: "c1", name: "so", response: "Go see {user}", cooldownSec: 12, level: "mod", keywords: ["shout"], count: 7, counter: true }],
      timers: [{ id: "t1", name: "plug", messages: ["Check the links"], mode: "both", intervalSec: 600, minChatLines: 5, offlineIntervalSec: 900, offlineMinChatLines: 2 }],
      filters: { blacklist: [{ word: "bad", action: "delete", timeoutSec: 30 }], whitelist: ["ok"] },
      regulars: ["Alice", "Bob", "alice"],
      quotes: [{ text: "hello", by: "alice", at: "2026-01-01T00:00:00.000Z" }],
    });
    expect(preview.source).toBe("stream-cleric");
    expect(preview.commands).toHaveLength(1);
    expect(preview.commands[0]).toMatchObject({ name: "so", response: "Go see {user}", cooldownSec: 12, level: "mod", keywords: ["shout"], count: 7, counter: true });
    expect(preview.timers).toHaveLength(1);
    expect(preview.timers[0]).toMatchObject({ name: "plug", mode: "both", intervalSec: 600, minChatLines: 5, offlineIntervalSec: 900, offlineMinChatLines: 2 });
    expect(preview.filters).not.toBeNull();
    expect(preview.filters?.blacklist).toHaveLength(1);
    expect(preview.filters?.whitelist).toEqual(["ok"]);
    expect(preview.regulars).toEqual(["alice", "bob"]);
    expect(preview.quotes).toEqual([{ text: "hello", by: "alice", at: Date.parse("2026-01-01T00:00:00.000Z") }]);
    expect(preview.skipped).toEqual([]);
  });

  it("refuses a canonical export from a newer format version, and accepts a missing one as v1", () => {
    const preview = previewImport({ format: "stream-cleric-bot", version: 2, commands: [] });
    expect(preview.commands).toEqual([]);
    expect(preview.notes.some((line) => line.includes("version 2"))).toBe(true);
    expect(preview.notes.some((line) => line.includes("Update"))).toBe(true);
    // The format doc says a missing version is v1 (#813a).
    const unversioned = previewImport({ format: "stream-cleric-bot", commands: [{ name: "so", response: "hi" }] });
    expect(unversioned.source).toBe("stream-cleric");
    expect(unversioned.commands.map((command) => command.name)).toEqual(["so"]);
    expect(unversioned.notes).toEqual([]);
  });

  it("names an unknown top-level section and unrecognized row fields", () => {
    const preview = previewImport({
      format: "stream-cleric-bot",
      version: 1,
      commands: [{ name: "so", response: "hi", weird: 1 }],
      timers: [{ name: "plug", messages: ["x"], intervalSec: 600, bogus: 2 }],
      mystery: [],
    });
    expect(preview.skipped.some((line) => line.includes("mystery"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("weird") && line.includes("command"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("bogus") && line.includes("timer"))).toBe(true);
  });

  it("rescues a foreign command and a foreign timer through the alias table", () => {
    const preview = previewImport({
      commands: [{ trigger: "hello", message: "hi there", permission: "moderator" }],
      timers: [{ name: "reminder", message: "Drink water", intervalMinutes: 30, lines: 2 }],
    });
    expect(preview.source).toBe("generic");
    expect(preview.commands).toHaveLength(1);
    expect(preview.commands[0]).toMatchObject({ name: "hello", response: "hi there", level: "mod" });
    expect(preview.timers).toHaveLength(1);
    expect(preview.timers[0]).toMatchObject({ name: "reminder", intervalSec: 1800, minChatLines: 2 });
  });

  it("keeps a canonical export out of Firebot and Helix detection", () => {
    const preview = previewImport({ format: "stream-cleric-bot", version: 1, commands: [{ name: "so", response: "hello" }] });
    expect(preview.effects).toEqual([]);
    expect(preview.twitchRewards).toEqual([]);
    expect(preview.source).toBe("stream-cleric");
  });

  it("round-trips a canonical export with zero skipped lines", () => {
    const file = defaultBotFile();
    file.commands = [
      { id: "c1", name: "so", response: "Go see {user}", enabled: true, cooldownSec: 5, userCooldownSec: 15, level: "everyone", aliases: ["shoutout"], keywords: ["so"], count: 3, counter: true, platforms: "twitch" },
    ];
    file.timers = [
      { id: "t1", name: "plug", enabled: true, messages: ["Check links"], messageIndex: 0, message: "Check links", mode: "both", intervalSec: 600, minChatLines: 5, linesSince: 0, lastFiredAt: 0, offlineIntervalSec: 900, offlineMinChatLines: 2, offlineLinesSince: 0, offlineLastFiredAt: 0, platforms: "twitch" },
    ];
    file.regulars = ["alice"];
    file.quotes = [{ id: 1, text: "hi", by: "bob", at: Date.parse("2026-01-01T00:00:00.000Z") }];
    const document = buildCanonicalExport(file, Date.parse("2026-12-25T18:40:00.000Z"));
    const preview = previewImport(JSON.parse(JSON.stringify(document)));
    expect(preview.source).toBe("stream-cleric");
    expect(preview.skipped).toEqual([]);
    expect(preview.commands).toHaveLength(1);
    expect(preview.timers).toHaveLength(1);
    expect(preview.regulars).toEqual(["alice"]);
    expect(preview.quotes).toHaveLength(1);
  });

  it("overwrites a colliding command and timer when asked", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-import-overwrite-"));
    const service = new BotService(new BotStore(dir), { clientId: () => "client", log: () => undefined });
    await service.importJson({ commands: [{ name: "so", response: "keep me" }], timers: [{ name: "plug", message: "old", intervalSec: 600 }] });
    const result = await service.addImported({
      commands: [{ name: "so", response: "replace me" }, { name: "new", response: "fresh" }],
      timers: [{ name: "plug", message: "new", intervalSec: 600 }],
      overwrite: true,
    });
    expect(result).toMatchObject({ commandsReplaced: 1, commandsAdded: 1, timersReplaced: 1 });
    const saved = service.snapshot(0);
    expect(saved.commands.find((command) => command.name === "so")?.response).toBe("replace me");
    expect(saved.timers.find((timer) => timer.name === "plug")?.message).toBe("new");
  });

  it("merges imported regulars and quotes without duplicating", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-import-extras-"));
    const service = new BotService(new BotStore(dir), { clientId: () => "client", log: () => undefined });
    const first = await service.addImported({
      commands: [],
      timers: [],
      regulars: ["Alice", "bob"],
      quotes: [{ text: "first quote", by: "alice", at: 0 }],
    });
    expect(first).toMatchObject({ regularsAdded: 2, quotesAdded: 1 });
    const second = await service.addImported({
      commands: [],
      timers: [],
      regulars: ["alice", "Carol"],
      quotes: [{ text: "first quote", by: "alice", at: 0 }, { text: "second", by: "bob", at: 0 }],
    });
    expect(second).toMatchObject({ regularsAdded: 1, quotesAdded: 1 });
    const saved = service.snapshot(0);
    expect(saved.regulars).toEqual(["alice", "bob", "carol"]);
    expect(saved.quotes).toHaveLength(2);
  });

  it("imports a canonical command with an empty response, as the preview and format doc say", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-import-empty-"));
    const service = new BotService(new BotStore(dir), { clientId: () => "client", log: () => undefined });
    const preview = previewImport({
      format: "stream-cleric-bot",
      version: 1,
      commands: [{ name: "quiet", response: "" }],
    });
    expect(preview.commands.map((command) => command.name)).toEqual(["quiet"]);
    const result = await service.addImported({ commands: preview.commands, timers: [] });
    expect(result.commandsAdded).toBe(1);
    expect(result.skipped).toEqual([]);
    expect(service.snapshot(0).commands.find((command) => command.name === "quiet")).toMatchObject({ name: "quiet", response: "" });
  });

  it("replaces filters when present and leaves them alone when absent", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-import-filters-"));
    const service = new BotService(new BotStore(dir), { clientId: () => "client", log: () => undefined });
    const withFilters = await service.addImported({
      commands: [],
      timers: [],
      filters: { blacklist: [{ word: "bad", action: "delete", timeoutSec: 30 }], whitelist: ["ok"] },
    });
    expect(withFilters.filtersApplied).toBe(true);
    expect(service.snapshot(0).filters.blacklist).toHaveLength(1);
    const without = await service.addImported({ commands: [], timers: [] });
    expect(without.filtersApplied).toBe(false);
    expect(service.snapshot(0).filters.blacklist).toHaveLength(1);
  });
});
