import { describe, expect, it } from "vitest";
import { buildCanonicalExport, canonicalExportFiles, renderCanonicalSummary } from "../packages/bot/src/bot-export";
import { normalizeHook } from "../packages/bot/src/chat-hook";
import { defaultBotFile, normalizeTimer, type BotCommand, type BotFile, type BotTimer } from "../packages/bot/src/model";

const EXPORTED_AT = Date.UTC(2026, 11, 25, 18, 40, 0, 0);
const QUOTE_AT = Date.UTC(2026, 10, 2, 12, 30, 0, 0);

function command(patch: Partial<BotCommand> = {}): BotCommand {
  return {
    id: "hello",
    name: "hello",
    response: "Hi there, {user}",
    enabled: true,
    cooldownSec: 5,
    userCooldownSec: 15,
    level: "everyone",
    aliases: [],
    count: 0,
    platforms: "twitch",
    ...patch,
  };
}

function timer(patch: Partial<BotTimer> = {}): BotTimer {
  return {
    id: "plug",
    name: "Plug",
    enabled: true,
    messages: ["Follow the channel!", "Toss a follow."],
    messageIndex: 1,
    message: "Toss a follow.",
    mode: "both",
    intervalSec: 600,
    minChatLines: 5,
    linesSince: 12,
    lastFiredAt: 123456,
    offlineIntervalSec: 1200,
    offlineMinChatLines: 8,
    offlineLinesSince: 3,
    offlineLastFiredAt: 654321,
    platforms: "twitch+youtube",
    ...patch,
  };
}

function fixture(): BotFile {
  const file = defaultBotFile();
  file.channelLogin = "identity-channel";
  file.broadcasterId = "987654321";
  file.youtubeChannelId = "UCidentitychannel00000001";
  file.accounts = { twitch: "channel", youtube: "channel" };
  file.portalPort = 5555;
  file.bindHost = "0.0.0.0";
  file.publicUrl = "https://secret-portal.example";
  file.commands = [
    command({
      count: 9,
      keywords: ["greet", "hello there"],
      counter: true,
      aliases: ["hi", "hey"],
      level: "mod",
      enabled: false,
      cooldownSec: 12,
      userCooldownSec: 34,
      platforms: "all",
    }),
  ];
  file.timers = [timer()];
  file.filters = {
    ...file.filters,
    blacklist: [{ word: "badword", action: "timeout", timeoutSec: 60 }],
    whitelist: ["goodword"],
  };
  file.regulars = ["ace", "bob"];
  file.quotes = [{ id: 12, text: "A memorable line", by: "coolmod", at: QUOTE_AT }];
  file.hooks = [
    normalizeHook({
      name: "secret hook",
      trigger: "ask",
      url: "https://hooks.example/inbound/SECRET-PATH?token=URL-TOKEN",
      secret: "hook-SECRET-VALUE",
      enabled: true,
    }) as NonNullable<ReturnType<typeof normalizeHook>>,
  ];
  return file;
}

describe("canonical bot export", () => {
  it("writes the format envelope at version 1", () => {
    const exported = buildCanonicalExport(fixture(), EXPORTED_AT);
    expect(Object.keys(exported).sort()).toEqual(
      ["commands", "exportedAt", "filters", "format", "quotes", "regulars", "source", "timers", "version"].sort(),
    );
    expect(exported).toMatchObject({
      format: "stream-cleric-bot",
      version: 1,
      source: "Stream Cleric",
      exportedAt: "2026-12-25T18:40:00.000Z",
    });
  });

  it("leaves credentials, identity, hooks, and portal settings out of the serialized file", () => {
    const { json } = canonicalExportFiles(fixture(), EXPORTED_AT);
    for (const value of [
      "hook-SECRET-VALUE",
      "hooks.example",
      "SECRET-PATH",
      "URL-TOKEN",
      "identity-channel",
      "987654321",
      "UCidentitychannel00000001",
      "secret-portal.example",
    ]) {
      expect(json).not.toContain(value);
    }
    for (const key of [
      "hooks",
      "secret",
      "channelLogin",
      "broadcasterId",
      "youtubeChannelId",
      "accounts",
      "thanks",
      "shoutout",
      "portalPort",
      "bindHost",
      "publicUrl",
    ]) {
      expect(json).not.toContain(`"${key}"`);
    }
  });

  it("exports the full command configuration, including counter values", () => {
    const exported = buildCanonicalExport(fixture(), EXPORTED_AT);
    expect(exported.commands[0]).toEqual({
      id: "hello",
      name: "hello",
      response: "Hi there, {user}",
      enabled: false,
      cooldownSec: 12,
      userCooldownSec: 34,
      level: "mod",
      aliases: ["hi", "hey"],
      keywords: ["greet", "hello there"],
      count: 9,
      counter: true,
      platforms: "all",
    });
  });

  it("exports timer configuration only, and the row normalizes back to the same configuration", () => {
    const exported = buildCanonicalExport(fixture(), EXPORTED_AT);
    for (const row of exported.timers) {
      for (const key of ["messageIndex", "message", "linesSince", "lastFiredAt", "offlineLinesSince", "offlineLastFiredAt"]) {
        expect(row).not.toHaveProperty(key);
      }
      const normalized = normalizeTimer({ ...row, message: row.messages[0] ?? "" });
      expect(normalized).not.toBeNull();
      expect(normalized).toMatchObject(row);
    }
  });

  it("converts quote times to RFC 3339 and drops the local quote id", () => {
    const exported = buildCanonicalExport(fixture(), EXPORTED_AT);
    expect(exported.quotes[0]).toEqual({ text: "A memorable line", by: "coolmod", at: "2026-11-02T12:30:00.000Z" });
    expect(exported.quotes[0]).not.toHaveProperty("id");
  });

  it("keeps the filters and regulars as held", () => {
    const file = fixture();
    const exported = buildCanonicalExport(file, EXPORTED_AT);
    expect(exported.filters).toEqual(file.filters);
    expect(exported.regulars).toEqual(["ace", "bob"]);
  });

  it("writes a summary with every section and a recognizable command line", () => {
    const summary = canonicalExportFiles(fixture(), EXPORTED_AT).summary;
    for (const heading of ["## Commands", "## Timers", "## Spam protection", "## Regulars", "## Quotes"]) {
      expect(summary).toContain(heading);
    }
    expect(summary).toContain("Exported 2026-12-25T18:40:00.000Z.");
    expect(summary).toContain("`!hello` — Hi there, {user} (mod; 12 seconds global, 34 seconds per user; aliases: hi, hey)");
    expect(summary).toContain("**Plug** — every 10 minutes, after 5 chat lines, live and offline, 2 messages.");
    expect(summary).toContain("`badword` — 1 minute timeout");
    expect(summary).toContain("Links: allowed.");
    expect(summary).toContain("Permit window: 1 minute");
    expect(summary).toContain("- ace");
    expect(summary).toContain('"A memorable line" — coolmod');
  });

  it("is deterministic for a given input and timestamp", () => {
    const file = fixture();
    const first = buildCanonicalExport(file, EXPORTED_AT);
    const second = buildCanonicalExport(file, EXPORTED_AT);
    expect(second).toEqual(first);
    expect(renderCanonicalSummary(second)).toBe(renderCanonicalSummary(first));

    const later = buildCanonicalExport(file, EXPORTED_AT + 3600_000);
    expect({ ...later, exportedAt: first.exportedAt }).toEqual(first);
    expect(renderCanonicalSummary(later).replace("2026-12-25T19:40:00.000Z", "2026-12-25T18:40:00.000Z")).toBe(renderCanonicalSummary(first));
  });
});
