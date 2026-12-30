import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { redact } from "../src/shared/redact";
import { assertAllowedExternal } from "../src/main/browser";
import { youtubeStudioUrl } from "../src/shared/platform/youtube-studio";
import { Logger } from "../src/shared/logger";
import { writePrivateJson } from "../src/shared/private-file";
import { mergeSettings, SettingsStore } from "../src/main/settings";
import { loadKickClient } from "../src/main/kick/files";
import { BotStore } from "../packages/bot/src/store";
import { TokenStore } from "../src/main/tokens";
import { DEFAULT_SETTINGS } from "../src/main/settings";
import { expectPrivateMode } from "./expect-mode";

describe("secret handling", () => {
  it("redacts oauth material and leaves ordinary text alone", () => {
    const raw =
      'Authorization: Bearer access-TESTTOKEN oauth:refresh-TESTTOKEN {"access_token":"access-TESTTOKEN","refresh_token":"refresh-TESTTOKEN"} device_code=device-TEST';
    const cleaned = redact(raw);
    expect(cleaned).not.toContain("access-TESTTOKEN");
    expect(cleaned).not.toContain("refresh-TESTTOKEN");
    expect(cleaned).not.toContain("device-TEST");
    expect(cleaned).toContain("[redacted]");
    expect(redact("joined #examplechannel")).toBe("joined #examplechannel");
  });

  it("writes settings and tokens as mode 0600 in a 0700 directory", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-secret-"));
    const settings = new SettingsStore(dir);
    await settings.update({ twitchClientId: "abc1234567890xyz" });
    expectPrivateMode(dir, 0o700);
    expectPrivateMode(settings.file, 0o600);

    const tokens = new TokenStore(dir);
    await tokens.save({
      clientId: "abc1234567890xyz",
      accessToken: "access-TESTTOKEN",
      refreshToken: "refresh-TESTTOKEN",
      expiresAt: Date.now() + 60_000,
      scopes: ["chat:read"],
      userId: "1",
      login: "examplechannel",
    });
    expectPrivateMode(tokens.file, 0o600);
    expect(tokens.current?.login).toBe("examplechannel");
    tokens.clear();
    expect(fs.existsSync(tokens.file)).toBe(false);

    const log = new Logger(path.join(dir, "logs", "stream-cleric.log"));
    log.info("session ready", { note: "oauth:should-not-leak" });
    await log.flush();
    const logText = fs.readFileSync(path.join(dir, "logs", "stream-cleric.log"), "utf8");
    expect(logText).not.toContain("should-not-leak");
    expectPrivateMode(path.join(dir, "logs", "stream-cleric.log"), 0o600);
  });

  it("tightens a token file that was left group-readable", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-mode-"));
    const file = path.join(dir, "tokens.json");
    await writePrivateJson(file, { accessToken: "x" });
    if (process.platform === "win32") {
      expect(() => new TokenStore(dir)).not.toThrow();
      expect(fs.existsSync(file)).toBe(true);
      return;
    }
    fs.chmodSync(file, 0o640);
    new TokenStore(dir);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("tightens Kick client, token, and relay files that were left group-readable", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-kick-mode-"));
    const client = path.join(dir, "kick-client.json");
    const tokens = path.join(dir, "kick-tokens.json");
    const relay = path.join(dir, "kick-relay.json");
    fs.writeFileSync(client, JSON.stringify({ clientId: "client12345", clientSecret: "super-secret-value" }));
    fs.writeFileSync(tokens, JSON.stringify({ accessToken: "kick-access", refreshToken: "kick-refresh" }));
    fs.writeFileSync(relay, JSON.stringify({ secret: "relay-secret-value" }));
    if (process.platform !== "win32") {
      fs.chmodSync(client, 0o644);
      fs.chmodSync(tokens, 0o644);
      fs.chmodSync(relay, 0o644);
    }
    loadKickClient(dir);
    expectPrivateMode(client, 0o600);
    expectPrivateMode(tokens, 0o600);
    expectPrivateMode(relay, 0o600);

    if (process.platform !== "win32") {
      fs.chmodSync(client, 0o644);
      fs.chmodSync(tokens, 0o644);
      fs.chmodSync(relay, 0o644);
    }
    new BotStore(dir);
    expectPrivateMode(client, 0o600);
    expectPrivateMode(tokens, 0o600);
    expectPrivateMode(relay, 0o600);
    expect(fs.readFileSync(client, "utf8")).toContain("super-secret-value");
  });

  it("rejects a bad channel id without replacing a valid one", () => {
    expect(() => mergeSettings(DEFAULT_SETTINGS, { youtubeChannelId: "not-a-channel" })).toThrow(/YouTube channel ID/);
    expect(DEFAULT_SETTINGS.twitchChannel).toBe("");
    expect(DEFAULT_SETTINGS.youtubeChannelId).toBe("");
    expect(mergeSettings(DEFAULT_SETTINGS, {}).twitchChannel).toBe("");
    expect(mergeSettings(DEFAULT_SETTINGS, { twitchChannel: "#ExampleChannel" }).twitchChannel).toBe("examplechannel");
  });

  it("only opens Twitch console and activate links", () => {
    expect(assertAllowedExternal("https://www.twitch.tv/activate?public=true&device-code=ABCDEFGH")).toContain(
      "twitch.tv/activate",
    );
    expect(assertAllowedExternal("https://dev.twitch.tv/console/apps")).toBe("https://dev.twitch.tv/console/apps");
    expect(() => assertAllowedExternal("https://evil.example/activate")).toThrow(/cannot be opened/);
    expect(() => assertAllowedExternal("https://www.twitch.tv/examplechannel")).toThrow(/cannot be opened/);
  });

  it("opens only this repo's latest release page", () => {
    expect(assertAllowedExternal("https://github.com/jay-conquers/stream-cleric/releases/latest")).toBe(
      "https://github.com/jay-conquers/stream-cleric/releases/latest",
    );
    expect(assertAllowedExternal("https://github.com/jay-conquers/stream-cleric/releases/tag/v0.18.0")).toBe(
      "https://github.com/jay-conquers/stream-cleric/releases/tag/v0.18.0",
    );
    expect(() => assertAllowedExternal("https://github.com/jay-conquers/stream-cleric/releases/download/v0.18.0/StreamCleric-0.18.0.AppImage")).toThrow(
      /cannot be opened/,
    );
    expect(() => assertAllowedExternal("https://github.com/jay-conquers/stream-cleric/releases/tag/v0.18.0-beta.1")).toThrow(
      /cannot be opened/,
    );
    expect(() => assertAllowedExternal("https://github.com/other/stream-cleric/releases/latest")).toThrow(/cannot be opened/);
    expect(() => assertAllowedExternal("https://github.com/other/stream-cleric/releases/tag/v0.18.0")).toThrow(/cannot be opened/);
  });

  it("opens the Cantrip verification page on the configured origin only", () => {
    expect(assertAllowedExternal("https://api.cantriplabs.com/device")).toBe("https://api.cantriplabs.com/device");
    expect(() => assertAllowedExternal("https://api.cantriplabs.com/account")).toThrow(/cannot be opened/);
    expect(() => assertAllowedExternal("https://api.cantriplabs.com.evil.example/device")).toThrow(/cannot be opened/);
    expect(() => assertAllowedExternal("http://api.cantriplabs.com/device")).toThrow(/cannot be opened/);

    const before = process.env.CANTRIP_API_URL;
    process.env.CANTRIP_API_URL = "http://127.0.0.1:8787";
    try {
      expect(assertAllowedExternal("http://127.0.0.1:8787/device")).toBe("http://127.0.0.1:8787/device");
      expect(() => assertAllowedExternal("http://127.0.0.1:8788/device")).toThrow(/cannot be opened/);
    } finally {
      if (before === undefined) delete process.env.CANTRIP_API_URL;
      else process.env.CANTRIP_API_URL = before;
    }
  });

  it("opens YouTube Studio for a known broadcast, channel, or the Studio home", () => {    const channel = `UC${"a".repeat(22)}`;
    const broadcast = youtubeStudioUrl({ broadcastId: "abcdefghijk", channelId: channel });
    const channelOnly = youtubeStudioUrl({ broadcastId: "not-an-id", channelId: channel });
    const home = youtubeStudioUrl({ broadcastId: "../watch", channelId: "channel" });
    expect(broadcast).toBe("https://studio.youtube.com/video/abcdefghijk/livestreaming");
    expect(channelOnly).toBe(`https://studio.youtube.com/channel/${channel}/livestreaming`);
    expect(home).toBe("https://studio.youtube.com/");
    expect(assertAllowedExternal(broadcast)).toBe(broadcast);
    expect(assertAllowedExternal(channelOnly)).toBe(channelOnly);
    expect(assertAllowedExternal(home)).toBe(home);
    expect(() => assertAllowedExternal("https://studio.youtube.com/video/abcdefghijk/edit")).toThrow(/cannot be opened/);
    expect(() => assertAllowedExternal("https://studio.youtube.com/watch?v=abcdefghijk")).toThrow(/cannot be opened/);
    expect(() => assertAllowedExternal("https://evil.example/video/abcdefghijk/livestreaming")).toThrow(/cannot be opened/);
    expect(() => assertAllowedExternal("https://studio.youtube.com.evil.example/")).toThrow(/cannot be opened/);
  });
});
