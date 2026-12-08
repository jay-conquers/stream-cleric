import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cronEveryMinutes, previewImport, previewTwitchRewards } from "../packages/bot/src/import-preview";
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
      if (url.endsWith(`/commands/${channel}`)) return Response.json(streamelements.commands);
      if (url.endsWith(`/timers/${channel}`)) return Response.json(streamelements.timers);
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
});
