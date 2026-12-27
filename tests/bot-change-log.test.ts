import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigGuard } from "../src/shared/config-guard";
import { flushDurableWrites, setDurablePerformer } from "../src/shared/durable-write";
import { BOT_CHANGE_CAP, readChangeLog, redactUrlShape } from "../packages/bot/src/change-log";
import { expectPrivateMode } from "./expect-mode";
import { FakeSocket } from "./helpers/fake-socket";
import { json, settle } from "./helpers/fetch-router";
import { CLIENT_ID, BotService, BotStore, YT_BOT_CHANNEL, createBot, readJson, tempDir, type BotFixture } from "./helpers/bot";

/** Every secret-shaped value here is an obviously fake string. A test asserts the fake does not reach bot-changes.json. */
const FAKE = {
  discordId: "000000000000000000",
  discordToken: "FAKEDISCORDDTOKEN000000000000",
  slackToken: "FAKESLACKTOKEN0000000000000000",
  password: "fake-password-000",
  oauth: "fakeoauth0000000000000000000000000",
  hookSecret: "hook-SECRET-FAKE-000",
  googleSecret: "google-SECRET-FAKE",
  accessToken: "bot-access-FAKE-TOKEN-STRING-0000",
  refreshToken: "bot-refresh-FAKE-TOKEN-STRING-0000",
  youtubeToken: "ya29.FAKEYOUTUBEACCESSTOKEN00000",
  youtubeRefresh: "yt-refresh-FAKE-TOKEN-STRING-000",
};

const fixtures: BotFixture[] = [];
const made: BotService[] = [];

function bot(options: Parameters<typeof createBot>[0] = {}): BotFixture {
  const fixture = createBot({ twitch: false, ...options });
  fixtures.push(fixture);
  return fixture;
}

/** A service on `store`, with the store's own guard, so a test can hold one of its files. */
function serviceOn(store: BotStore, log: (message: string) => void = () => undefined): BotService {
  const created = new BotService(store, { clientId: () => CLIENT_ID, log: (_level, message) => log(message) });
  made.push(created);
  return created;
}

afterEach(async () => {
  for (const service of made) service.stop();
  made.length = 0;
  for (const fixture of fixtures) fixture.stop();
  fixtures.length = 0;
  vi.unstubAllGlobals();
  FakeSocket.reset();
});

const recordFile = (dir: string) => path.join(dir, "bot-changes.json");

/** What the record file holds, as text, once every save has landed. */
async function recordText(dir: string): Promise<string> {
  await settle();
  await flushDurableWrites();
  return fs.readFileSync(recordFile(dir), "utf8");
}

describe("a webhook URL in the change record", () => {
  it("keeps the host and the route shape, and replaces a credential in the path: the Discord shape", () => {
    expect(redactUrlShape(`https://discord.example/api/webhooks/${FAKE.discordId}/${FAKE.discordToken}`)).toBe(
      "discord.example/api/webhooks/[redacted]/[redacted]",
    );
  });

  it("covers the Slack shape, where the credential is the last segment under services", () => {
    expect(redactUrlShape(`https://hooks.slack.example/services/T00000000/B00000000/${FAKE.slackToken}`)).toBe(
      "hooks.slack.example/services/T00000000/B00000000/[redacted]",
    );
  });

  it("drops the query string, the fragment, and any name or password", () => {
    expect(redactUrlShape(`https://name:${FAKE.password}@discord.example:8443/api/webhooks/${FAKE.discordId}/${FAKE.discordToken}?wait=true#fake`)).toBe(
      "discord.example:8443/api/webhooks/[redacted]/[redacted]",
    );
  });

  it("leaves an ordinary route as it is", () => {
    expect(redactUrlShape("https://hooks.example/in")).toBe("hooks.example/in");
    expect(redactUrlShape("http://127.0.0.1:4788/hook")).toBe("127.0.0.1:4788/hook");
  });

  it("replaces an id that is all digits, and a segment that cannot be decoded", () => {
    expect(redactUrlShape("https://hooks.example/id/0123456789")).toBe("hooks.example/id/[redacted]");
    expect(redactUrlShape("https://hooks.example/id/123456789")).toBe("hooks.example/id/123456789");
    expect(redactUrlShape("https://hooks.example/in/%E0%A4%A")).toBe("hooks.example/in/[redacted]");
  });

  it("replaces a long segment whatever its characters, and one that was encoded more than once", () => {
    // A credential can carry characters a route word never does, such as the padding of a base64 value.
    expect(redactUrlShape("https://hooks.example/in/AbCdEfGh12+XY=")).toBe("hooks.example/in/[redacted]");
    expect(redactUrlShape("https://hooks.example/in/some.long.name")).toBe("hooks.example/in/[redacted]");
    expect(redactUrlShape("https://hooks.example/in/%2541%2542%2543%2544%2545%2546")).toBe("hooks.example/in/[redacted]");
  });

  it("passes a value that is not a URL through the shared URL rule", () => {
    expect(redactUrlShape("not a url")).toBe("not a url");
    expect(redactUrlShape(`paste oauth:${FAKE.oauth}`)).toBe("paste oauth:[redacted]");
  });
});

describe("bot change record", () => {
  it("records each edit the desk makes, once its save has landed, as the desk's", async () => {
    const { service, dir } = bot();
    await service.saveCommand({ name: "hi", response: "hello" });
    await service.saveCommand({ name: "hi", response: "hi there" });
    await service.deleteCommand("hi");
    await service.deleteCommand("not-saved");
    await service.saveTimer({ name: "plug", message: "follow" });
    await service.deleteTimer("plug");
    await service.saveHook({ name: "reader", trigger: "ask", url: "https://hooks.example/in" });
    await service.deleteHook("reader");
    await service.saveFilters({ links: { enabled: true } });
    await service.saveExtras({ shoutout: { template: "SO {target}" } });
    await service.setAccounts({ twitch: "channel" });
    await service.setAccounts({ twitch: "channel" });
    await service.setEnabledPlatforms(["twitch"]);
    await service.saveGoogleClient({ clientId: "fake.apps.googleusercontent.com", clientSecret: FAKE.googleSecret });

    // A delete that matches nothing and a save that changes nothing are not recorded.
    expect(service.changeLog().map((row) => [row.area, row.op, row.name, row.via])).toEqual([
      ["commands", "add", "hi", "desk"],
      ["commands", "update", "hi", "desk"],
      ["commands", "delete", "hi", "desk"],
      ["timers", "add", "plug", "desk"],
      ["timers", "delete", "plug", "desk"],
      ["hooks", "add", "reader", "desk"],
      ["hooks", "delete", "reader", "desk"],
      ["filters", "update", "filters", "desk"],
      ["extras", "update", "shoutout", "desk"],
      ["accounts", "update", "posting accounts", "desk"],
      ["platforms", "update", "enabled", "desk"],
      ["accounts", "update", "google client", "desk"],
    ]);
    const [added, updated, deleted, timer] = service.changeLog();
    // The row as it was saved. The use counter the chat engine keeps on the same row is not part of it.
    expect(added).toEqual({
      t: expect.any(Number),
      area: "commands",
      op: "add",
      name: "hi",
      via: "desk",
      after: { id: "hi", name: "hi", response: "hello", enabled: true, cooldownSec: 5, userCooldownSec: 15, level: "everyone", aliases: [], keywords: [], platforms: "twitch" },
    });
    expect(updated).toMatchObject({ op: "update", before: { response: "hello" }, after: { response: "hi there" } });
    expect(deleted).toMatchObject({ op: "delete", before: { name: "hi", response: "hi there" } });
    expect(deleted?.after).toBeUndefined();
    expect(timer).toMatchObject({ area: "timers", op: "add", after: { name: "plug", messages: ["follow"] } });
    expect(timer?.after).not.toHaveProperty("lastFiredAt");
    expect(service.changeLog()[8]).toMatchObject({ before: { helix: true }, after: { template: "SO {target}" } });
    expect(service.changeLog()[9]).toMatchObject({
      before: { twitch: "bot", youtube: "bot", youtubeApiPoll: false },
      after: { twitch: "channel", youtube: "bot", youtubeApiPoll: false },
    });
    // No list was saved before, so every platform was on.
    expect(service.changeLog()[10]).toMatchObject({ before: null, after: ["twitch"] });
    expect(service.changeLog()[11]).toMatchObject({ before: { clientId: "" }, after: { clientId: "fake.apps.googleusercontent.com", clientSecret: "[redacted]" } });

    // The file holds exactly what the record holds, and a restart loads it again.
    await recordText(dir);
    expectPrivateMode(recordFile(dir), 0o600);
    expect(readJson(dir, "bot-changes.json")).toEqual({ version: 1, entries: service.changeLog() });
    const again = serviceOn(new BotStore(dir));
    expect(again.changeLog()).toEqual(service.changeLog());
  });

  it("records a hook edit with the host and the shape of its path, and never the secret in the path or the hook", async () => {
    const { service, dir } = bot();
    await service.saveHook({
      name: "reader",
      trigger: "ask",
      url: `https://discord.example/api/webhooks/${FAKE.discordId}/${FAKE.discordToken}?wait=true`,
      secret: FAKE.hookSecret,
      reply: "chat",
    });
    const [added] = service.changeLog();
    expect(added).toMatchObject({ area: "hooks", op: "add", name: "reader", via: "desk" });
    expect(added?.after).toMatchObject({ url: "discord.example/api/webhooks/[redacted]/[redacted]", secret: "[redacted]", reply: "chat" });
    await service.saveHook({ name: "reader", trigger: "ask", url: "https://hooks.example/in" });
    expect(service.changeLog()[1]).toMatchObject({
      op: "update",
      before: { url: "discord.example/api/webhooks/[redacted]/[redacted]", secret: "[redacted]" },
      after: { url: "hooks.example/in", secret: "[redacted]" },
    });

    const text = await recordText(dir);
    for (const value of [FAKE.discordId, FAKE.discordToken, FAKE.hookSecret, "wait=true"]) expect(text).not.toContain(value);
    // The hook itself still has what it signs with.
    expect(readJson(dir, "bot.json").hooks[0]).toMatchObject({ url: "https://hooks.example/in", secret: FAKE.hookSecret });
  });

  it("records a filter edit as the rules, with only the words that left or arrived", async () => {
    const { service } = bot();
    await service.saveFilters({ blacklist: [{ word: "slur", action: "ban", timeoutSec: 60 }], whitelist: ["mod"], links: { enabled: true } });
    await service.saveFilters({ blacklist: [{ word: "slur", action: "ban", timeoutSec: 60 }, { word: "spam", action: "timeout", timeoutSec: 30 }], whitelist: [] });
    const [, edited] = service.changeLog();
    // The second save kept the blocked word and added one, and removed the allowed one. Each side names only what left or arrived.
    expect(edited).toMatchObject({
      area: "filters",
      op: "update",
      before: { links: { enabled: true }, blacklist: [], whitelist: ["mod"] },
      after: { links: { enabled: true }, blacklist: [{ word: "spam", action: "timeout", timeoutSec: 30 }], whitelist: [] },
    });
  });

  it("records a quote edit as the quotes that left and the ones that arrived", async () => {
    const { service } = bot();
    await service.saveExtras({ quotes: ["first", "second"] });
    await service.saveExtras({ quotes: ["first", "third"] });
    const [, added] = service.changeLog();
    expect(added).toMatchObject({ area: "extras", op: "update", name: "quotes", before: { count: 2, removed: [] }, after: { count: 3 } });
    expect(added?.after).toMatchObject({ added: [expect.objectContaining({ id: 3, text: "third" })] });
    // A replaced list numbers its quotes again. Every quote that was there left, even the first one, whose number is used again.
    await service.saveExtras({ quotes: ["only"], replaceQuotes: true });
    const replaced = service.changeLog()[2];
    expect(replaced).toMatchObject({ op: "replace", before: { count: 3 }, after: { count: 1 } });
    expect(replaced?.before).toMatchObject({
      removed: [
        expect.objectContaining({ id: 1, text: "first" }),
        expect.objectContaining({ id: 2, text: "second" }),
        expect.objectContaining({ id: 3, text: "third" }),
      ],
    });
    expect(replaced?.after).toMatchObject({ added: [expect.objectContaining({ id: 1, text: "only" })] });
  });

  it("scrubs a secret-shaped value inside prose, and leaves ordinary prose alone (#816)", async () => {
    const { service, dir } = bot();
    const secret = "FAKEWEBHOOKTOKEN000000000000";
    await service.saveCommand({ name: "hookline", response: `see https://discord.example/api/webhooks/000000000000000000/${secret} now` });
    await service.saveCommand({ name: "plain", response: "Live: cooking stream" });
    const text = await recordText(dir);
    expect(text).not.toContain(secret);
    expect(text).not.toContain("000000000000000000");
    expect(text).toContain("discord.example/api/webhooks/[redacted]/[redacted]");
    expect(text).toContain("Live: cooking stream");
  });

  it("records an import as one entry per area it carried, with counts, and never the content", async () => {
    const { service, dir } = bot();
    await service.importConfig({
      commands: [{ name: "one", response: "IMPORTED-RESPONSE-TEXT" }, { name: "two", response: "2" }],
      filters: { permitSec: 30 },
      hooks: [{ name: "reader", trigger: "ask", url: "https://hooks.example/in", secret: FAKE.hookSecret }],
      channelLogin: "imported",
    });
    expect(service.changeLog().map((row) => [row.area, row.op, row.name, row.before, row.after, row.via])).toEqual([
      ["commands", "replace", "config", { count: 0 }, { count: 2 }, "import"],
      ["hooks", "replace", "config", { count: 0 }, { count: 1 }, "import"],
      ["filters", "replace", "config", { blocked: 0, allowed: 0 }, { blocked: 0, allowed: 0 }, "import"],
      ["import", "update", "config", { channel: "examplechannel", broadcasterId: "42" }, { channel: "imported", broadcasterId: "42" }, "import"],
    ]);
    const text = await recordText(dir);
    expect(text).not.toContain("IMPORTED-RESPONSE-TEXT");
    expect(text).not.toContain(FAKE.hookSecret);
  });

  it("records a merge import as a replace and an import that only adds as an add, each with counts", async () => {
    const { service } = bot();
    await service.importJson({ commands: [{ command: "one", response: "1" }, { command: "two", response: "2" }] });
    await service.importJson({ commands: [{ command: "two", response: "replaced" }] });
    await service.addImported({ commands: [{ name: "three", response: "3" }], timers: [{ name: "brb", message: "soon" }] });
    expect(service.changeLog().map((row) => [row.area, row.op, row.name, row.before, row.after])).toEqual([
      ["commands", "replace", "json", { count: 0 }, { count: 2, imported: 2 }],
      ["commands", "replace", "json", { count: 2 }, { count: 2, imported: 1 }],
      ["commands", "add", "add", { count: 2 }, { count: 3, added: 1 }],
      ["timers", "add", "add", { count: 0 }, { count: 1, added: 1 }],
    ]);
  });

  it("never records the StreamElements JWT an import ran with", async () => {
    const channel = "a".repeat(24);
    const jwt = `fakeheader.${Buffer.from(JSON.stringify({ channel })).toString("base64url")}.FAKESIGNATURE`;
    const { service } = bot({
      extra: (request) => {
        if (request.where === `api.streamelements.com/kappa/v2/bot/commands/${channel}`) return json([{ command: "se", response: "from SE" }]);
        if (request.where === `api.streamelements.com/kappa/v2/bot/timers/${channel}`) return json([]);
        return undefined;
      },
    });
    await service.importSe(jwt);
    expect(service.changeLog()).toEqual([expect.objectContaining({ area: "commands", op: "replace", name: "streamelements", via: "import" })]);
    expect(JSON.stringify(service.changeLog())).not.toContain("FAKESIGNATURE");
  });

  it("records that a token import set a session, and never the token", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const { service, dir } = bot();
    await service.importTokens({ accessToken: FAKE.accessToken, refreshToken: FAKE.refreshToken, userId: "900", login: "clericbot" });
    const [session] = service.changeLog();
    expect(session).toMatchObject({
      area: "import",
      op: "replace",
      name: "twitch session",
      via: "import",
      before: null,
      after: { accessToken: "[redacted]", refreshToken: "[redacted]", userId: "900", login: "clericbot" },
    });
    await service.importTokens({ accessToken: `${FAKE.accessToken}-again`, refreshToken: FAKE.refreshToken, userId: "900", login: "clericbot" });
    // The session that was there before is marked the same way.
    expect(service.changeLog()[1]).toMatchObject({ before: { accessToken: "[redacted]", refreshToken: "[redacted]" }, after: { login: "clericbot" } });
    await service.importYoutubeTokens({ accessToken: FAKE.youtubeToken, refreshToken: FAKE.youtubeRefresh, channelId: YT_BOT_CHANNEL, title: "Bot" });
    expect(service.changeLog()[2]).toMatchObject({
      name: "youtube session",
      after: { accessToken: "[redacted]", refreshToken: "[redacted]", channelId: YT_BOT_CHANNEL, title: "Bot" },
    });

    const text = await recordText(dir);
    for (const value of [FAKE.accessToken, FAKE.refreshToken, FAKE.youtubeToken, FAKE.youtubeRefresh]) expect(text).not.toContain(value);
    // The session files hold the tokens. The record is what leaves them out.
    expect(readJson(dir, "bot-tokens.json").accessToken).toBe(`${FAKE.accessToken}-again`);
  });

  it("does not record an add the bot did not keep, because the list was full", async () => {
    // Both lists keep a fixed number and drop a new row past the last one.
    const full = bot({ config: { commands: Array.from({ length: 400 }, (_, index) => ({ name: `c${index}`, response: "x" })) } });
    expect(full.service.snapshot(0).commands).toHaveLength(400);
    await full.service.saveCommand({ name: "onemore", response: "y" });
    expect(full.service.snapshot(0).commands).toHaveLength(400);
    expect(full.service.changeLog()).toEqual([]);

    const { service } = bot();
    for (let index = 0; index < 20; index += 1) await service.saveHook({ name: `hook-${index}`, trigger: "ask", url: "https://hooks.example/in" });
    expect(service.changeLog()).toHaveLength(20);
    await service.saveHook({ name: "onemore", trigger: "ask", url: "https://hooks.example/in" });
    expect(service.snapshot(0).hooks.map((hook) => hook.name)).not.toContain("onemore");
    expect(service.changeLog()).toHaveLength(20);
  });

  it("records nothing when the save fails, and the edit fails the way it always did", async () => {
    const { service } = bot();
    await flushDurableWrites();
    setDurablePerformer(() => Promise.reject(new Error("disk full")));
    await expect(service.saveCommand({ name: "hi", response: "hello" })).rejects.toThrow("disk full");
    setDurablePerformer(null);
    expect(service.changeLog()).toEqual([]);
    expect(service.snapshot(0).commands).toEqual([]);
  });

  it("never fails an edit when the record cannot be saved, and keeps recording in memory", async () => {
    const said: string[] = [];
    const guard = new ConfigGuard();
    const store = new BotStore(tempDir(), guard);
    const service = serviceOn(store, (message) => said.push(message));
    // The store's own start-up writes are done, then the record file is held:
    // the store's rule for a file a newer build left behind.
    await flushDurableWrites();
    guard.protectFile(store.changeLogFile, "bot-changes.json was left by a newer build.");
    await service.saveCommand({ name: "hi", response: "hello" });
    await service.saveCommand({ name: "bye", response: "goodbye" });
    expect(service.snapshot(0).commands.map((command) => command.name)).toEqual(["hi", "bye"]);
    await settle();
    expect(service.changeLog().map((row) => row.name)).toEqual(["hi", "bye"]);
    expect(said).toEqual(["could not save the bot change record"]);
  });
});

describe("the snapshot's change rows", () => {
  const KEYS = ["area", "name", "op", "t", "via"];

  it("carry only the five fields the desk reads, never what a change read or left", async () => {
    const { service } = bot();
    await service.saveHook({ name: "reader", trigger: "ask", url: "https://hooks.example/in", secret: FAKE.hookSecret });
    await service.saveHook({ name: "reader", trigger: "ask", url: "https://hooks.example/in", secret: `${FAKE.hookSecret}-two` });
    const rows = service.snapshot(0).changes;
    expect(rows).toEqual([
      { t: expect.any(Number), area: "hooks", op: "add", name: "reader", via: "desk" },
      { t: expect.any(Number), area: "hooks", op: "update", name: "reader", via: "desk" },
    ]);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(KEYS);
    // The record itself still holds what the edit was, redacted. The snapshot
    // is the five plain fields and nothing else: a secret can be in either
    // side of a change, and the desk has no use for all that config.
    expect(service.changeLog()[0]?.after).toMatchObject({ secret: "[redacted]" });
    const text = JSON.stringify(rows);
    expect(text).not.toContain(FAKE.hookSecret);
    expect(text).not.toContain("[redacted]");
  });

  it("hold the newest rows and no more than the desk's cap of 80", async () => {
    const { service } = bot();
    for (let index = 0; index < 85; index += 1) await service.saveCommand({ name: `cmd${index}`, response: "x" });
    expect(service.changeLog()).toHaveLength(85);
    const rows = service.snapshot(0).changes;
    expect(rows).toHaveLength(80);
    expect(rows[0]?.name).toBe("cmd5");
    expect(rows.at(-1)?.name).toBe("cmd84");
  });
});

describe("bot-changes.json", () => {
  const row = (index: number) => ({ t: index, area: "commands", op: "add", name: `command-${index}`, after: { response: "hi" }, via: "desk" });

  it("keeps 1,000 entries and trims a file that holds more to the newest", () => {
    expect(BOT_CHANGE_CAP).toBe(1_000);
    const entries = readChangeLog({ version: 1, entries: Array.from({ length: 1_100 }, (_, index) => row(index)) });
    expect(entries).toHaveLength(1_000);
    expect(entries[0]?.name).toBe("command-100");
  });

  it("loads as far as it can: a row from a build this one does not know is left out, and the rest are kept", () => {
    expect(readChangeLog(null)).toEqual([]);
    expect(readChangeLog({ entries: [row(1)] })).toEqual([]);
    expect(readChangeLog({ version: 2, entries: [row(1)] })).toEqual([]);
    const entries = readChangeLog({ version: 1, entries: [row(1), { ...row(2), area: "widgets" }, { ...row(3), op: "merge" }, { ...row(4), via: "cli" }, "text"] });
    expect(entries.map((entry) => entry.name)).toEqual(["command-1"]);
  });

  it("keeps before and after when they are present and leaves them out when they are not", () => {
    expect(readChangeLog({ version: 1, entries: [{ ...row(1), before: null, after: ["twitch"] }] })[0]).toEqual({ ...row(1), before: null, after: ["twitch"] });
    expect(readChangeLog({ version: 1, entries: [{ ...row(1), before: "text" }] })[0]).toEqual(row(1));
  });
});
