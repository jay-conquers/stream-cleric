import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigGuard } from "../src/shared/config-guard";
import { flushDurableWrites, setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import { readModLog } from "../packages/bot/src/mod-log";
import { expectPrivateMode } from "./expect-mode";
import { FakeSocket } from "./helpers/fake-socket";
import { bodyOf, settle, until } from "./helpers/fetch-router";
import {
  CLIENT_ID,
  BotService,
  BotStore,
  connectTwitch,
  createBot,
  readJson,
  tempDir,
  twitchChat,
  type BotFixture,
} from "./helpers/bot";

const fixtures: BotFixture[] = [];
const made: BotService[] = [];

function bot(options: Parameters<typeof createBot>[0] = {}): BotFixture {
  const fixture = createBot(options);
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  for (const service of made) service.stop();
  made.length = 0;
  for (const fixture of fixtures) fixture.stop();
  fixtures.length = 0;
  vi.unstubAllGlobals();
  FakeSocket.reset();
});

/** The service with pushLog open, so a test can fill the log without a thousand chat lines. */
class LogService extends BotService {
  note(action: string, user: string): void {
    this.pushLog({ t: Date.now(), action, user, text: `row for ${user}`, by: "test" });
  }
}

function service(store: BotStore, log: (message: string) => void = () => undefined): LogService {
  const created = new LogService(store, { clientId: () => CLIENT_ID, log: (_level, message) => log(message) });
  made.push(created);
  return created;
}

const ace = { login: "ace", userId: "7", name: "Ace" };
const coolmod = { login: "coolmod", userId: "8", name: "CoolMod", badges: ["moderator"] };
const troll = { login: "troll", userId: "666", name: "Troll" };
const command = (patch: Record<string, unknown>) => ({ cooldownSec: 0, userCooldownSec: 0, enabled: true, ...patch });
const logFile = (dir: string) => path.join(dir, "bot-log.json");

describe("bot moderation log", () => {
  it("keeps the last 1,000 entries and lets the oldest go, in memory and in the file", async () => {
    const dir = tempDir();
    const log = service(new BotStore(dir));
    for (let index = 0; index < 1_005; index += 1) log.note("command", `viewer-${index}`);
    expect(log.modLog()).toHaveLength(1_000);
    expect(log.modLog()[0]?.user).toBe("viewer-5");
    expect(log.modLog().at(-1)?.user).toBe("viewer-1004");
    await settle();
    await flushDurableWrites();
    const saved = readJson(dir, "bot-log.json");
    expect(saved.version).toBe(1);
    expect(saved.entries).toHaveLength(1_000);
    expect(saved.entries[0].user).toBe("viewer-5");
  });

  it("saves entries pushed in one turn as one write, never a write per entry", async () => {
    const dir = tempDir();
    const log = service(new BotStore(dir));
    // The store's own start-up writes are done before the disk write is counted.
    await flushDurableWrites();
    const writes: string[] = [];
    setDurablePerformer((request) => {
      writes.push(path.basename(request.file));
      return writeAtomically(request.file, request.data);
    });
    for (let index = 0; index < 40; index += 1) log.note("command", `viewer-${index}`);
    // Nothing is written while the entries are pushed.
    expect(fs.existsSync(logFile(dir))).toBe(false);
    await settle();
    await flushDurableWrites();
    expect(writes).toEqual(["bot-log.json"]);
    expect(readJson(dir, "bot-log.json").entries).toHaveLength(40);
  });

  it("keeps every entry when the bot restarts", async () => {
    const fixture = bot({
      config: { commands: [command({ name: "hello", response: "Hi {user}" })], filters: { blacklist: [{ word: "badword", action: "ban", timeoutSec: 60 }] } },
    });
    const socket = await connectTwitch(fixture);
    socket.receive(twitchChat({ ...ace, text: "!hello" }));
    await until(() => fixture.twitchSays().length === 1, "reply");
    socket.receive(twitchChat({ ...troll, text: "you BADWORD", messageId: "bad-1" }));
    await until(() => fixture.service.modLog().some((entry) => entry.action === "ban"), "the ban entry");
    const before = fixture.service.modLog();
    expect(before.map((entry) => entry.action)).toEqual(["command", "ban"]);
    await settle();
    await flushDurableWrites();
    expectPrivateMode(logFile(fixture.dir), 0o600);
    fixture.stop();

    // A restart loads what the file holds, with what each moderation action read and left.
    const again = service(new BotStore(fixture.dir));
    expect(again.modLog()).toEqual(before);
    // The desk's rows are the five fields it reads.
    expect(again.snapshot(0).log).toEqual([
      { t: expect.any(Number), action: "command", user: "ace", text: "!hello", by: "bot" },
      { t: expect.any(Number), action: "ban", user: "troll", text: "blacklist:badword", by: "filter" },
    ]);
  });

  it("writes nothing until an entry arrives, and tightens a file left readable", async () => {
    const empty = tempDir();
    service(new BotStore(empty));
    await settle();
    await flushDurableWrites();
    expect(fs.existsSync(logFile(empty))).toBe(false);

    const dir = tempDir();
    fs.writeFileSync(logFile(dir), `${JSON.stringify({ version: 1, entries: [{ t: 1, action: "old", user: "viewer", text: "", by: "bot" }] })}\n`, { mode: 0o644 });
    const log = service(new BotStore(dir));
    expectPrivateMode(logFile(dir), 0o600);
    expect(log.modLog().map((entry) => entry.action)).toEqual(["old"]);
    log.note("command", "viewer");
    await settle();
    await flushDurableWrites();
    expect(readJson(dir, "bot-log.json").entries).toHaveLength(2);
  });

  it("records what a ban read right before it ran and what it left", async () => {
    const fixture = bot({ config: { filters: { blacklist: [{ word: "badword", action: "ban", timeoutSec: 60 }] } } });
    const socket = await connectTwitch(fixture);
    socket.receive(twitchChat({ ...troll, text: "you BADWORD", messageId: "bad-1" }));
    await until(() => fixture.service.modLog().length === 1, "the ban entry");
    expect(fixture.service.modLog()).toEqual([
      {
        t: expect.any(Number),
        action: "ban",
        user: "troll",
        text: "blacklist:badword",
        by: "filter",
        // The viewer, the message the filter acted on, and what the punishment left behind.
        before: { author: "troll", userId: "666", message: { id: "bad-1", text: "you BADWORD" } },
        after: { banned: true, deleted: true },
      },
    ]);
    expect(bodyOf(fixture.sent("api.twitch.tv/helix/moderation/bans", "POST")[0])).toEqual({ data: { user_id: "666", reason: "blacklist:badword" } });
  });

  it("records a delete, a timeout, and an unban the same way", async () => {
    const fixture = bot({ config: { filters: { links: { enabled: true, action: "delete", timeoutSec: 30 } } } });
    const socket = await connectTwitch(fixture);
    socket.receive(twitchChat({ ...troll, text: "visit https://spam.example now", messageId: "spam-1" }));
    await until(() => fixture.service.modLog().length === 1, "the delete entry");
    // A delete leaves nothing behind, so `after` is null.
    expect(fixture.service.modLog()[0]).toEqual({
      t: expect.any(Number),
      action: "delete",
      user: "troll",
      text: "link",
      by: "filter",
      before: { author: "troll", userId: "666", message: { id: "spam-1", text: "visit https://spam.example now" } },
      after: null,
    });

    socket.receive(twitchChat({ ...coolmod, text: "!timeout troll 30 spam" }));
    await until(() => fixture.sent("api.twitch.tv/helix/moderation/bans", "POST").length === 1, "the timeout");
    // A moderator who names a viewer acts on no message.
    expect(fixture.service.modLog()[1]).toEqual({
      t: expect.any(Number),
      action: "timeout",
      user: "troll",
      text: "30s spam",
      by: "coolmod",
      before: { author: "troll", userId: "666", message: null },
      after: { timeoutSec: 30 },
    });

    socket.receive(twitchChat({ ...coolmod, text: "!unban troll" }));
    await until(() => fixture.service.modLog().length === 3, "the unban entry");
    expect(fixture.service.modLog()[2]).toMatchObject({
      action: "unban",
      before: { author: "troll", userId: "666", message: null },
      after: { banned: false },
    });
  });

  it("records neither field on an entry that changes nothing", async () => {
    const fixture = bot({ config: { commands: [command({ name: "hello", response: "Hi {user}" })] } });
    const socket = await connectTwitch(fixture);
    socket.receive(twitchChat({ ...ace, text: "!hello" }));
    await until(() => fixture.twitchSays().length === 1, "reply");
    expect(fixture.service.modLog()).toEqual([{ t: expect.any(Number), action: "command", user: "ace", text: "!hello", by: "bot" }]);
    await settle();
    await flushDurableWrites();
    expect(readJson(fixture.dir, "bot-log.json").entries).toEqual([{ t: expect.any(Number), action: "command", user: "ace", text: "!hello", by: "bot" }]);
  });

  it("records null for what it read when the platform could not find the target, and nothing else changes", async () => {
    const fixture = bot();
    const socket = await connectTwitch(fixture);
    // The fake Twitch directory has no user called ghost.
    socket.receive(twitchChat({ ...coolmod, text: "!ban ghost" }));
    await until(() => fixture.sent("api.twitch.tv/helix/users").some((call) => call.query.get("login") === "ghost"), "the lookup");
    await settle();
    expect(fixture.sent("api.twitch.tv/helix/moderation/bans", "POST")).toEqual([]);
    expect(fixture.service.modLog()).toEqual([{ t: expect.any(Number), action: "ban", user: "ghost", text: "", by: "coolmod", before: null }]);
  });

  it("records null when the read fails, writes the error it always wrote, and keeps moderating", async () => {
    const fixture = bot({
      extra: (request) => {
        if (request.where === "api.twitch.tv/helix/users" && request.query.get("login") === "ghost") throw new Error("Twitch returned HTTP 502.");
        return undefined;
      },
    });
    const socket = await connectTwitch(fixture);
    socket.receive(twitchChat({ ...coolmod, text: "!ban ghost" }));
    await until(() => fixture.service.modLog().length === 2, "the ban entry and its error");
    expect(fixture.service.modLog()[0]).toEqual({ t: expect.any(Number), action: "ban", user: "ghost", text: "", by: "coolmod", before: null });
    expect(fixture.service.modLog()[1]).toMatchObject({ action: "error", user: "coolmod", text: "Twitch returned HTTP 502.", by: "bot" });
    // The next thing a moderator does still runs.
    socket.receive(twitchChat({ ...coolmod, text: "!permit ace 30" }));
    await until(() => fixture.twitchSays().length === 1, "the next action");
    expect(fixture.twitchSays()).toEqual(["ace can post a link for 30s."]);
  });

  it("never fails the bot when the file cannot be written, says so once, and saves again when it can", async () => {
    const said: string[] = [];
    const dir = tempDir();
    const log = service(new BotStore(dir), (message) => said.push(message));
    // The store's own start-up writes are done before the disk "fails".
    await flushDurableWrites();
    setDurablePerformer(() => Promise.reject(new Error("disk full")));
    expect(() => {
      log.note("command", "viewer-1");
      log.note("command", "viewer-2");
    }).not.toThrow();
    await settle();
    expect(log.modLog().map((entry) => entry.user)).toEqual(["viewer-1", "viewer-2"]);
    expect(said).toEqual(["could not save the bot moderation log"]);

    setDurablePerformer(null);
    log.note("command", "viewer-3");
    await settle();
    await flushDurableWrites();
    expect(readJson(dir, "bot-log.json").entries).toHaveLength(3);
    expect(said).toHaveLength(1);
  });

  it("keeps the log in memory when the store will not let the file be replaced", async () => {
    const said: string[] = [];
    const dir = tempDir();
    const guard = new ConfigGuard();
    const store = new BotStore(dir, guard);
    const log = service(store, (message) => said.push(message));
    // The store's rule for a file a newer build left behind: it stays as it is.
    // Reading the file as missing marks it replaceable, so the hold goes on after the log has loaded.
    guard.protectFile(store.logFile, "bot-log.json was left by a newer build.");
    log.note("command", "viewer-1");
    log.note("command", "viewer-2");
    await settle();
    expect(log.modLog()).toHaveLength(2);
    expect(said).toEqual(["could not save the bot moderation log"]);
    expect(fs.existsSync(logFile(dir))).toBe(false);
  });

  it("hands out a copy, so a caller cannot change what is kept or saved", async () => {
    const dir = tempDir();
    const log = service(new BotStore(dir));
    log.note("ban", "viewer");
    log.modLog().push({ t: 0, action: "delete", user: "intruder", text: "", by: "x" });
    log.note("command", "viewer");
    await settle();
    await flushDurableWrites();
    expect(readJson(dir, "bot-log.json").entries.map((entry: { user: string }) => entry.user)).toEqual(["viewer", "viewer"]);
  });
});

describe("bot-log.json", () => {
  const entry = (user: string) => ({ t: 1, action: "command", user, text: `!${user}`, by: "bot" });

  it("loads as far as it can: a missing version or a bad row does not cost the good rows", () => {
    expect(readModLog(null)).toEqual([]);
    // Not this file's shape, and a newer build's file: neither is guessed at.
    expect(readModLog({ entries: [entry("a")] })).toEqual([]);
    expect(readModLog({ version: 2, entries: [entry("a")] })).toEqual([]);
    const kept = readModLog({ version: 1, entries: [entry("a"), { t: 2, action: "ban", user: "b" }, "text", entry("c")] });
    expect(kept.map((row) => row.user)).toEqual(["a", "c"]);
  });

  it("keeps before and after when they are well shaped, and leaves out one that is not", () => {
    const before = { author: "viewer", userId: "7", message: null };
    expect(readModLog({ version: 1, entries: [{ ...entry("a"), action: "ban", before, after: { banned: true } }] })[0]).toEqual({
      ...entry("a"),
      action: "ban",
      before,
      after: { banned: true },
    });
    expect(readModLog({ version: 1, entries: [{ ...entry("a"), before: null, after: null }] })[0]).toEqual({ ...entry("a"), before: null, after: null });
    expect(readModLog({ version: 1, entries: [{ ...entry("a"), before: "text", after: 7 }] })[0]).toEqual(entry("a"));
  });

  it("trims a file that is over the cap to the newest 1,000", () => {
    const rows = readModLog({ version: 1, entries: Array.from({ length: 1_100 }, (_, index) => entry(`viewer-${index}`)) });
    expect(rows).toHaveLength(1_000);
    expect(rows[0]?.user).toBe("viewer-100");
  });

  it("loads a damaged file as empty, keeps a copy of what was there, and writes a new one on the next entry", async () => {
    const dir = tempDir();
    fs.writeFileSync(logFile(dir), "{ not json");
    const log = service(new BotStore(dir));
    expect(log.modLog()).toEqual([]);
    await flushDurableWrites();
    const copy = fs.readdirSync(dir).find((name) => name.startsWith("bot-log.json.bak-"));
    expect(copy).toBeDefined();
    expect(fs.readFileSync(path.join(dir, copy ?? ""), "utf8")).toBe("{ not json");
    log.note("command", "viewer");
    await settle();
    await flushDurableWrites();
    expect(readJson(dir, "bot-log.json").entries).toHaveLength(1);
  });
});
