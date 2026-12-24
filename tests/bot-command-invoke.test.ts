import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BROADCASTER_ID,
  BOT_LOGIN,
  BOT_USER_ID,
  CHANNEL,
  CLIENT_ID,
  BotService,
  connectTwitch,
  createBot,
  startHttp,
  twitchBotTokens,
  twitchChat,
  type BotFixture,
} from "./helpers/bot";
import { json, settle, until } from "./helpers/fetch-router";
import { FakeSocket } from "./helpers/fake-socket";
import { FOLLOW_SCOPE_MESSAGE } from "../src/shared/shoutout-play";
import { isBotInvokeResult, syntheticTag } from "../src/shared/bot-invoke";
import { BUILT_IN_ELIGIBILITY, BUILT_IN_GROUPS, elevationLeak, emptyDecision, levelAllows } from "../packages/bot/src/engine";
import { emptyMemory, type BotDecision, type RuntimeMemory } from "../packages/bot/src/model";
import type { BotInvokeInput, BotInvokeOutcome, BotInvokeResult } from "../src/shared/bot-invoke";

/**
 * bot_command_invoke at the bot engine (#580): one synthetic line through the
 * real engine, the seven outcomes, and the rulings that hold it to a viewer's
 * permissions. The MCP side of the tool (planner, confirm, audit, seam) is in
 * tests/mcp-command-invoke.test.ts.
 */

const fixtures: BotFixture[] = [];
const servers: { close: () => Promise<void> }[] = [];

function bot(options: Parameters<typeof createBot>[0] = {}): BotFixture {
  const created = createBot(options);
  fixtures.push(created);
  return created;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  fixtures.splice(0).forEach((fixture) => fixture.stop());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSocket.reset();
});

/** normalizeCommand fills a missing cooldown with its default, so every test command says zero unless it means one. */
const command = (patch: Record<string, unknown>) => ({ cooldownSec: 0, userCooldownSec: 0, enabled: true, ...patch });
const TAG = "synthetic:Cursor";

function invoke(fixture: BotFixture, command: string, args = "", platform = "twitch", by = "Cursor"): Promise<BotInvokeResult> {
  return fixture.service.invokeCommand({ platform, command, args, by });
}

function rows(fixture: BotFixture): { action: string; user: string; text: string; by: string }[] {
  return fixture.service.snapshot(0).log;
}

interface PlatformView {
  sendMessage(text: string): Promise<void>;
  timeoutUser(userId: string, seconds: number, reason: string): Promise<void>;
  banUser(userId: string, reason: string): Promise<void>;
  unbanUser(userId: string): Promise<void>;
  deleteMessage(messageId: string): Promise<void>;
  factsFor(userId: string): Promise<unknown>;
  builtinLookup(kind: "followage" | "accountage" | "shoutout", login: string, speakerName: string, by?: string): Promise<string>;
  speakerFollows?(userId: string): Promise<"yes" | "no" | "scope" | "unknown">;
  postingIdentity(): { userId: string; login: string } | null;
}

function registryOf(service: BotService): { get(id: string): PlatformView | undefined } {
  return (service as unknown as { registry: { get(id: string): PlatformView | undefined } }).registry;
}

function memoryOf(service: BotService): RuntimeMemory {
  return (service as unknown as { memory: RuntimeMemory }).memory;
}

/** Spies on every moderation method of one platform: a synthetic invocation must never reach one. */
function moderationSpies(service: BotService, id = "twitch") {
  const platform = registryOf(service).get(id);
  if (!platform) throw new Error(`No ${id} platform in this bot.`);
  return {
    timeout: vi.spyOn(platform, "timeoutUser"),
    ban: vi.spyOn(platform, "banUser"),
    unban: vi.spyOn(platform, "unbanUser"),
    deleteMessage: vi.spyOn(platform, "deleteMessage"),
  };
}

function expectNoModeration(spies: ReturnType<typeof moderationSpies>): void {
  expect(spies.timeout).not.toHaveBeenCalled();
  expect(spies.ban).not.toHaveBeenCalled();
  expect(spies.unban).not.toHaveBeenCalled();
  expect(spies.deleteMessage).not.toHaveBeenCalled();
  expect(fixtureModerationCalls()).toEqual([]);
}

/** The Helix moderation calls the bot made: deletes, timeouts, bans, unbans. */
function fixtureModerationCalls(): string[] {
  const calls: string[] = [];
  for (const fixture of fixtures) {
    for (const call of fixture.calls) {
      if (call.where === "api.twitch.tv/helix/moderation/chat") calls.push(`delete ${call.method}`);
      if (call.where === "api.twitch.tv/helix/moderation/bans") calls.push(`ban ${call.method}`);
    }
  }
  return calls;
}

/** A Kick-enabled bot whose Kick platform posts nowhere real. */
async function kickBot(options: Parameters<typeof createBot>[0] = {}): Promise<{ fixture: BotFixture; send: ReturnType<typeof vi.spyOn> }> {
  const fixture = bot({
    ...options,
    files: {
      "kick-tokens.json": { clientId: "kick-client", accessToken: "kick-access-TESTTOKEN", refreshToken: "kick-refresh-TESTTOKEN", expiresAt: Date.now() + 3_600_000, scopes: [], userId: "777", login: "kickchan", slug: "kickchan" },
      ...options.files,
    },
  });
  await fixture.service.rememberEnabledPlatforms(["twitch", "kick"]);
  const kick = registryOf(fixture.service).get("kick");
  if (!kick) throw new Error("No Kick platform in this bot.");
  return { fixture, send: vi.spyOn(kick, "sendMessage").mockResolvedValue(undefined) };
}

describe("built-in classification (the enumerating test)", () => {
  const ENGINE = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../packages/bot/src/engine.ts"), "utf8");

  /** The body of builtInCommand: from its signature to the closing brace of the function. */
  function builtInRegion(source: string): string {
    const start = source.indexOf("function builtInCommand(");
    if (start === -1) throw new Error("builtInCommand was not found in engine.ts. If it moved, move this scan with it.");
    const end = source.indexOf("\n}\n", start);
    if (end === -1) throw new Error("The end of builtInCommand was not found.");
    return source.slice(start, end);
  }

  /**
   * Every name a built-in branch can match, however it is written: a direct
   * comparison, a switch case, or a name held in a list the parsed name is
   * looked up in. A name is a bare lowercase word, so a reply sentence is not
   * mistaken for one. A bare word inside any list, Set, or lookup call counts
   * as a name: that is what makes a `new Set([...]).has(parsed.name)` or an
   * `includes` trip this scan. A one-word reply kept in a list belongs in
   * `NOT_NAMES`, below, with the reason beside it.
   */
  const NOT_NAMES: readonly string[] = [];

  function namesIn(region: string): Set<string> {
    const names = new Set<string>();
    const bare = (text: string): string[] => [...text.matchAll(/"([a-z][a-z0-9_]*)"/g)].map((match) => match[1] ?? "").filter((name) => !NOT_NAMES.includes(name));
    for (const match of region.matchAll(/parsed\.name\s*[!=]==\s*"([a-z][a-z0-9_]*)"/g)) names.add(match[1] ?? "");
    for (const match of region.matchAll(/"([a-z][a-z0-9_]*)"\s*[!=]==\s*parsed\.name/g)) names.add(match[1] ?? "");
    for (const match of region.matchAll(/case\s+"([a-z][a-z0-9_]*)"\s*:/g)) names.add(match[1] ?? "");
    for (const list of region.matchAll(/\[([^\]]*)\]/g)) {
      // `BotDecision["log"]` is a type's field, not a list of names.
      if (/\w/.test(region[Number(list.index) - 1] ?? "")) continue;
      for (const name of bare(list[1] ?? "")) names.add(name);
    }
    for (const call of region.matchAll(/(?:new Set|[.](?:includes|has|some|every))\(([^()]*)\)/g)) for (const name of bare(call[1] ?? "")) names.add(name);
    return names;
  }

  /**
   * The names in builtInCommand, plus any `.name === "..."` comparison
   * elsewhere in the engine, so a built-in added outside this function still
   * trips the test.
   */
  function comparedNames(): Set<string> {
    const names = namesIn(builtInRegion(ENGINE));
    for (const match of ENGINE.matchAll(/\.name\s*[!=]==\s*"([a-z][a-z0-9_]*)"/g)) names.add(match[1] ?? "");
    return names;
  }

  const PINNED_GROUPS = {
    permit: { eligibility: "moderation-path", names: ["permit"] },
    moderation: { eligibility: "moderation-path", names: ["timeout", "ban", "unban"] },
    commands: { eligibility: "output-only", names: ["commands", "cmds"] },
    age: { eligibility: "output-only", names: ["followage", "howlong", "accountage"] },
    shoutout: { eligibility: "side-effect", names: ["so", "shoutout"] },
    quote: { eligibility: "side-effect", names: ["quote"] },
  };

  const PINNED_TABLE: Record<string, string> = {
    permit: "moderation-path",
    timeout: "moderation-path",
    ban: "moderation-path",
    unban: "moderation-path",
    commands: "output-only",
    cmds: "output-only",
    followage: "output-only",
    howlong: "output-only",
    accountage: "output-only",
    so: "side-effect",
    shoutout: "side-effect",
    quote: "side-effect",
  };

  it("holds six built-in groups and twelve names, with the classification each one was given", () => {
    expect(Object.keys(BUILT_IN_GROUPS)).toHaveLength(6);
    expect(BUILT_IN_GROUPS).toEqual(PINNED_GROUPS);
    const names = Object.values(BUILT_IN_GROUPS).flatMap((group) => [...group.names]);
    expect(names).toHaveLength(12);
    expect(new Set(names).size).toBe(12);
    // The table's own values, read directly: a behavioural probe cannot tell a misclassified !permit from a side-effect one.
    expect(BUILT_IN_ELIGIBILITY).toEqual(PINNED_TABLE);
  });

  it("covers every name builtInCommand compares, so a built-in added without an entry fails here", () => {
    const scanned = comparedNames();
    expect([...scanned].sort()).toEqual(Object.keys(PINNED_TABLE).sort());
    for (const name of scanned) expect(BUILT_IN_ELIGIBILITY[name], name).toBeDefined();
  });

  it("reads the name set in the shapes a future branch could take", () => {
    // The scan itself is checked on a comparison, a list, a switch, and a Set.
    const shapes = [
      'if (parsed.name === "warn") return null;',
      'if (["warn", "to"].includes(parsed.name)) return null;',
      'switch (parsed.name) {\n  case "warn":\n    return null;\n}',
      'const names = new Set(["warn", "to"]);\nif (names.has(parsed.name)) return null;',
      'const names = ["warn"];\nif (names.some((item) => item === parsed.name)) return null;',
    ];
    for (const shape of shapes) {
      const names = namesIn(`function builtInCommand() {\n  ${shape}\n}\n`);
      expect(names.has("warn"), shape).toBe(true);
    }
    // A reply sentence is not a name, and a comparison elsewhere in the engine is read too.
    expect([...namesIn('if (parsed.name === "pong") return { say: ["pong says hello"] };\n')]).toEqual(["pong"]);
    expect([...comparedNames()]).toContain("quote");
  });

  it("runs every name through the door: a moderation name is refused before the engine, any other reaches it", async () => {
    const fixture = bot({
      config: {
        shoutout: { audience: { mods: false, vips: false, subscribers: false, followers: false, everyone: true } },
        commands: [command({ name: "hello", response: "Hi {user}" })],
      },
      apis: { follows: { "7": "2024-01-01T00:00:00Z", [BOT_USER_ID]: "2024-01-01T00:00:00Z" } },
    });
    fixture.apis.users[BOT_LOGIN] = { id: BOT_USER_ID, login: BOT_LOGIN, display_name: BOT_LOGIN, created_at: "2015-01-01T00:00:00Z" };
    const spies = moderationSpies(fixture.service);
    for (const [name, eligibility] of Object.entries(BUILT_IN_ELIGIBILITY)) {
      const result = await invoke(fixture, name, name === "quote" || name === "commands" || name === "cmds" ? "" : "ace");
      expect(result.ok, name).toBe(true);
      if (!result.ok) throw new Error(name);
      const outcome = (result as Extract<BotInvokeResult, { ok: true }>).outcome;
      if (eligibility === "moderation-path") {
        expect(outcome, name).toEqual({ outcome: "permission-refused", platform: "twitch", command: name, reason: "excluded-moderation" });
      } else {
        // With an audience that lets a viewer in, every invocable built-in runs and is reported as the name it answers as.
        expect(outcome, name).toMatchObject({ outcome: "fired", platform: "twitch", kind: "built-in" });
        expect(outcome.command, name).toBe(name === "cmds" ? "commands" : name === "shoutout" ? "so" : name === "howlong" ? "followage" : name);
      }
      expectNoModeration(spies);
    }
    // Each invocable built-in posted its answer.
    expect(fixture.twitchSays()).toHaveLength(8);
    expect(memoryOf(fixture.service).permits.size).toBe(0);
    // The built-ins that gate on permission inside the engine refuse a line with no roles, as themselves and not as exclusions.
    const gated = bot();
    expect(await invoke(gated, "so", "ace")).toEqual({ ok: true, outcome: { outcome: "permission-refused", platform: "twitch", command: "so" } });
    expect(await invoke(gated, "quote", "add one")).toEqual({ ok: true, outcome: { outcome: "permission-refused", platform: "twitch", command: "quote" } });
  });
});

describe("bot_command_invoke at the engine", () => {
  it("fires a saved command as the posting account and reports exactly what posted", async () => {
    const fixture = bot({ config: { commands: [command({ name: "hello", response: "Hi {user} and {touser}" })] } });
    const result = await invoke(fixture, "hello", "there");
    expect(result).toEqual({
      ok: true,
      outcome: { outcome: "fired", platform: "twitch", command: "hello", kind: "custom", sent: ["Hi clericbot and there"] },
    });
    const sent = fixture.sent("api.twitch.tv/helix/chat/messages", "POST")[0];
    expect(JSON.parse(sent?.body ?? "{}")).toEqual({ broadcaster_id: BROADCASTER_ID, sender_id: BOT_USER_ID, message: "Hi clericbot and there" });
    expect(sent?.headers.authorization).toBe("Bearer bot-access-TESTTOKEN");
    const log = rows(fixture);
    expect(log).toEqual([
      expect.objectContaining({ action: "command", user: BOT_LOGIN, text: "!hello", by: TAG }),
      { t: expect.any(Number), action: "invoke", user: BOT_LOGIN, text: "fired !hello there", by: TAG },
    ]);
    expect(readCommandCount(fixture)).toBe(1);
  });

  it("reports the name that ran when the caller used an alias", async () => {
    const fixture = bot({ config: { commands: [command({ name: "greet", aliases: ["hi", "hey"], response: "Yo" })] } });
    expect(await invoke(fixture, "HI")).toMatchObject({ ok: true, outcome: { outcome: "fired", command: "greet", kind: "custom", sent: ["Yo"] } });
    expect(rows(fixture)[0]).toMatchObject({ action: "command", text: "!greet", by: TAG });
  });

  it("runs a built-in and names it by the name it answers as", async () => {
    const fixture = bot({
      config: {
        shoutout: { audience: { mods: false, vips: false, subscribers: false, followers: false, everyone: true } },
        commands: [command({ name: "hello", response: "Hi" }), command({ name: "secret", response: "s3cret", level: "mod" })],
      },
    });
    expect(await invoke(fixture, "cmds")).toMatchObject({ ok: true, outcome: { outcome: "fired", command: "commands", kind: "built-in", sent: ["Commands: !hello"] } });
    expect(await invoke(fixture, "shoutout", "ace")).toMatchObject({ ok: true, outcome: { outcome: "fired", command: "so", kind: "built-in" } });
    expect(await invoke(fixture, "accountage", "ace")).toMatchObject({ ok: true, outcome: { outcome: "fired", command: "accountage", kind: "built-in" } });
    expect(await invoke(fixture, "quote")).toMatchObject({ ok: true, outcome: { outcome: "fired", command: "quote", kind: "built-in", sent: ["No quotes yet."] } });
  });

  it("reports a command with an empty reply as fired, with nothing sent", async () => {
    const fixture = bot({ config: { commands: [command({ name: "quiet", response: "" })] } });
    expect(await invoke(fixture, "quiet")).toEqual({ ok: true, outcome: { outcome: "fired", platform: "twitch", command: "quiet", kind: "custom", sent: [] } });
    expect(fixture.twitchSays()).toEqual([]);
    expect(readCommandCount(fixture)).toBe(1);
  });

  it("reports the built-in's own usage text as the command answering", async () => {
    const fixture = bot({ config: { shoutout: { audience: { mods: false, vips: false, subscribers: false, followers: false, everyone: true } } } });
    expect(await invoke(fixture, "so")).toMatchObject({ ok: true, outcome: { outcome: "fired", command: "so", kind: "built-in", sent: ["Usage: !so username"] } });
    expect(fixture.twitchSays()).toEqual(["Usage: !so username"]);
  });

  it("refuses an unknown command and a disabled one cleanly, with nothing in chat", async () => {
    const fixture = bot({ config: { commands: [command({ name: "off", response: "no", enabled: false })] } });
    expect(await invoke(fixture, "nope", "x")).toEqual({ ok: true, outcome: { outcome: "unknown-command", platform: "twitch", command: "nope" } });
    expect(await invoke(fixture, "off")).toEqual({ ok: true, outcome: { outcome: "disabled-command", platform: "twitch", command: "off" } });
    expect(fixture.twitchSays()).toEqual([]);
    expect(rows(fixture).map((row) => row.text)).toEqual(["unknown-command !nope x", "disabled-command !off"]);
    // A saved command for another platform is not a command here.
    const elsewhere = bot({ config: { commands: [command({ name: "elsewhere", response: "x", platforms: "kick" })] } });
    expect(await invoke(elsewhere, "elsewhere")).toMatchObject({ outcome: { outcome: "unknown-command" } });
  });

  it("runs the follower-gated shoutout end to end and signs every row it writes", async () => {
    const fixture = bot({
      config: { shoutout: { audience: { mods: false, vips: false, subscribers: false, followers: true, everyone: false } } },
      apis: { follows: { "7": "2024-01-01T00:00:00Z", [BOT_USER_ID]: "2024-01-01T00:00:00Z" } },
    });
    const result = await invoke(fixture, "so", "friend");
    expect(result).toMatchObject({ ok: true, outcome: { outcome: "fired", command: "so", kind: "built-in", sent: ["Go follow friend at twitch.tv/friend! They were last playing Valorant."] } });
    expect(fixture.twitchSays()).toEqual(["Go follow friend at twitch.tv/friend! They were last playing Valorant."]);
    expect(fixture.sent("api.twitch.tv/helix/chat/shoutouts", "POST")).toHaveLength(1);
    expect(rows(fixture).map((row) => [row.action, row.user, row.by])).toEqual([
      ["shoutout", "friend", TAG],
      ["shoutout", "friend", TAG],
      ["shoutout", "friend", TAG],
      ["invoke", BOT_LOGIN, TAG],
    ]);
    expect(rows(fixture).map((row) => row.text)).toEqual(["", "lookup: answered", "send: sent", "fired !so friend"]);
  });

  it("keeps the cooldown: the second attempt reports the time left and does not fire", async () => {
    const fixture = bot({ config: { commands: [command({ name: "hello", response: "Hi", cooldownSec: 30 })] } });
    expect(await invoke(fixture, "hello")).toMatchObject({ ok: true, outcome: { outcome: "fired" } });
    const second = await invoke(fixture, "hello", "again");
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("cooldown");
    expect(second.outcome.outcome).toBe("on-cooldown");
    expect(second.outcome.remainingSec).toBeGreaterThan(0);
    expect(second.outcome.remainingSec).toBeLessThanOrEqual(30);
    expect(second.outcome).toMatchObject({ platform: "twitch", command: "hello", cooldown: "global" });
    expect(fixture.twitchSays()).toEqual(["Hi"]);
    expect(rows(fixture).at(-1)?.text).toMatch(/^on-cooldown !hello again — \d+s left \(global\)$/);
  });

  it("reports the per-user bucket when only that one blocks", async () => {
    const fixture = bot({ config: { commands: [command({ name: "hello", response: "Hi", userCooldownSec: 45 })] } });
    expect(await invoke(fixture, "hello")).toMatchObject({ outcome: { outcome: "fired" } });
    expect(await invoke(fixture, "hello")).toMatchObject({ outcome: { outcome: "on-cooldown", cooldown: "user" } });
    expect(rows(fixture).at(-1)?.text).toMatch(/^on-cooldown !hello — \d+s left \(user\)$/);
    // The user bucket is keyed by the posting account's id. A chatter has their own.
    const socket = await connectTwitch(fixture);
    socket.receive(twitchChat({ login: "ace", userId: "7", text: "!hello" }));
    await until(() => fixture.twitchSays().length === 2, "chatter reply");
  });

  it("reports the bucket with the longer time left, and the global one on a tie", async () => {
    const fixture = bot({ config: { commands: [command({ name: "long", response: "A", cooldownSec: 60, userCooldownSec: 10 }), command({ name: "tie", response: "B", cooldownSec: 60, userCooldownSec: 60 })] } });
    expect(await invoke(fixture, "long")).toMatchObject({ outcome: { outcome: "fired" } });
    expect(await invoke(fixture, "long")).toMatchObject({ outcome: { outcome: "on-cooldown", cooldown: "global" } });
    expect(await invoke(fixture, "tie")).toMatchObject({ outcome: { outcome: "fired" } });
    expect(await invoke(fixture, "tie")).toMatchObject({ outcome: { outcome: "on-cooldown", cooldown: "global" } });
  });

  it("reports a cooldown a chatter started, and a synthetic fire starts the cooldown chatters wait out", async () => {
    const waiting = bot({ config: { commands: [command({ name: "hello", response: "Hi", cooldownSec: 60 })] } });
    const socket = await connectTwitch(waiting);
    socket.receive(twitchChat({ login: "ace", userId: "7", text: "!hello" }));
    await until(() => waiting.twitchSays().length === 1, "chatter fire");
    const blocked = await invoke(waiting, "hello");
    expect(blocked).toMatchObject({ outcome: { outcome: "on-cooldown", command: "hello", cooldown: "global" } });
    if (blocked.ok) expect(blocked.outcome.remainingSec).toBeGreaterThan(55);
    expect(waiting.twitchSays()).toEqual(["Hi"]);

    const starting = bot({ config: { commands: [command({ name: "hello", response: "Hi", cooldownSec: 60 })] } });
    expect(await invoke(starting, "hello")).toMatchObject({ outcome: { outcome: "fired" } });
    const second = await connectTwitch(starting);
    second.receive(twitchChat({ login: "ace", userId: "7", text: "!hello" }));
    await settle(60);
    expect(starting.twitchSays()).toEqual(["Hi"]);
  });

  it("keeps each platform's cooldown to itself", async () => {
    const { fixture, send } = await kickBot({ config: { commands: [command({ name: "hello", response: "Hi", cooldownSec: 60, platforms: "all" })] } });
    expect(await invoke(fixture, "hello", "", "twitch")).toMatchObject({ outcome: { outcome: "fired", platform: "twitch" } });
    expect(await invoke(fixture, "hello", "", "kick")).toMatchObject({ outcome: { outcome: "fired", platform: "kick", sent: ["Hi"] } });
    expect(send).toHaveBeenCalledWith("Hi");
    expect(await invoke(fixture, "hello", "", "twitch")).toMatchObject({ outcome: { outcome: "on-cooldown", platform: "twitch" } });
    expect(await invoke(fixture, "hello", "", "kick")).toMatchObject({ outcome: { outcome: "on-cooldown", platform: "kick" } });
  });

  it("refuses a command above everyone, while the bot account itself is a moderator", async () => {
    const fixture = bot({
      config: {
        commands: [
          command({ name: "modsonly", response: "s3cret", level: "mod" }),
          command({ name: "vipsonly", response: "s3cret", level: "vip" }),
          command({ name: "broadcast", response: "s3cret", level: "broadcaster" }),
          command({ name: "subsonly", response: "s3cret", level: "sub" }),
        ],
      },
    });
    for (const [name, level] of [["modsonly", "mod"], ["vipsonly", "vip"], ["broadcast", "broadcaster"], ["subsonly", "sub"]] as const) {
      expect(await invoke(fixture, name, "x"), level).toEqual({ ok: true, outcome: { outcome: "permission-refused", platform: "twitch", command: name, needs: level } });
    }
    expect(fixture.twitchSays()).toEqual([]);
    expect(rows(fixture).filter((row) => row.action === "ignored").map((row) => row.text)).toEqual([
      "!modsonly needs mod",
      "!vipsonly needs vip",
      "!broadcast needs broadcaster",
      "!subsonly needs sub",
    ]);
    expect(rows(fixture).every((row) => row.by === TAG)).toBe(true);
    // The refusal never reached the cooldown: nothing was spent.
    expect(rows(fixture).filter((row) => row.action === "invoke").map((row) => row.text)).toEqual([
      "permission-refused !modsonly x — needs mod",
      "permission-refused !vipsonly x — needs vip",
      "permission-refused !broadcast x — needs broadcaster",
      "permission-refused !subsonly x — needs sub",
    ]);
  });

  it("lists only the commands a viewer may use", async () => {
    const fixture = bot({ config: { commands: [command({ name: "hello", response: "Hi" }), command({ name: "modsonly", response: "s", level: "mod" }), command({ name: "off", response: "s", enabled: false })] } });
    expect(await invoke(fixture, "commands")).toMatchObject({ outcome: { outcome: "fired", sent: ["Commands: !hello"] } });
  });

  it("never runs a moderation built-in, through its name, an alias of a saved command, or a folded spelling", async () => {
    const fixture = bot({
      config: {
        commands: [
          command({ name: "hammer", aliases: ["timeout", "ban", "unban", "permit"], response: "bye {touser}" }),
          command({ name: "time-out", response: "folded onto the built-in" }),
        ],
      },
    });
    const spies = moderationSpies(fixture.service);
    // The bot folds a name as it reads it from chat: `!time-out` and `!TIMEOUT` are the built-in.
    for (const name of ["timeout", "ban", "unban", "permit", "TIMEOUT", "time-out", "!BAN"]) {
      const result = await invoke(fixture, name, "ace 10");
      expect(result, name).toEqual({ ok: true, outcome: { outcome: "permission-refused", platform: "twitch", command: folded(name), reason: "excluded-moderation" } });
    }
    expect(fixture.twitchSays()).toEqual([]);
    expect(memoryOf(fixture.service).permits.size).toBe(0);
    expectNoModeration(spies);
    expect(rows(fixture)).toHaveLength(7);
    expect(rows(fixture).every((row) => row.action === "invoke" && row.by === TAG)).toBe(true);
    expect(rows(fixture)[0]).toMatchObject({ user: BOT_LOGIN, text: "permission-refused !timeout ace 10 — a moderation command, which this door never runs" });
  });

  it("runs the saved command a Twitch-only built-in leaves free on another platform", async () => {
    const { fixture, send } = await kickBot({
      config: {
        commands: [
          command({ name: "so", response: "kick shout to {touser}", platforms: "all" }),
          command({ name: "followage", response: "no follow age here", platforms: "all" }),
        ],
        shoutout: { audience: { mods: false, vips: false, subscribers: false, followers: false, everyone: true } },
      },
    });
    expect(await invoke(fixture, "so", "mate", "kick")).toMatchObject({ outcome: { outcome: "fired", platform: "kick", command: "so", kind: "custom", sent: ["kick shout to mate"] } });
    expect(await invoke(fixture, "followage", "", "kick")).toMatchObject({ outcome: { outcome: "fired", platform: "kick", command: "followage", kind: "custom" } });
    expect(send).toHaveBeenCalledTimes(2);
    // On Twitch the built-in is what `!so` reaches, and it is a side-effect one.
    expect(await invoke(fixture, "so", "mate", "twitch")).toMatchObject({ outcome: { outcome: "fired", platform: "twitch", command: "so", kind: "built-in" } });
    expect(rows(fixture).filter((row) => row.action === "command").map((row) => [row.user, row.by])).toEqual([
      ["kickchan", TAG],
      ["kickchan", TAG],
    ]);
  });

  it("refuses a quote change without posting the built-in's refusal or writing a quote row", async () => {
    const fixture = bot({ config: { quotes: [{ id: 1, text: "kept", by: "ace", at: 1 }] } });
    for (const args of ["add one more", "remove 1", "del 1", "delete 1"]) {
      expect(await invoke(fixture, "quote", args), args).toEqual({ ok: true, outcome: { outcome: "permission-refused", platform: "twitch", command: "quote" } });
    }
    expect(fixture.twitchSays()).toEqual([]);
    expect(fixture.service.snapshot(0).quotes).toEqual([{ id: 1, text: "kept", by: "ace", at: 1 }]);
    expect(rows(fixture).some((row) => row.action === "quote")).toBe(false);
    expect(rows(fixture)).toHaveLength(4);
    // Reading is the built-in answering.
    expect(await invoke(fixture, "quote", "1")).toMatchObject({ outcome: { outcome: "fired", sent: ["Quote #1: kept"] } });
    expect(rows(fixture).find((row) => row.action === "quote")).toMatchObject({ text: "1", by: TAG });
  });

  describe("the !so refusals, and which one is reported when two apply", () => {
    const followersOnly = { mods: false, vips: false, subscribers: false, followers: true, everyone: false };

    it("reports the audience refusal of a built-in ahead of a saved command of the same name that is off", async () => {
      // The engine tries the built-in first, and the line only reaches the saved command because the built-in refused.
      const fixture = bot({ config: { commands: [command({ name: "so", response: "custom", enabled: false })] } });
      expect(await invoke(fixture, "so", "friend")).toEqual({ ok: true, outcome: { outcome: "permission-refused", platform: "twitch", command: "so" } });
      expect(fixture.twitchSays()).toEqual([]);
      expect(rows(fixture).map((row) => [row.action, row.text, row.by])).toEqual([
        ["shoutout", "gate: deny — audience mods; roles: none", TAG],
        ["invoke", "permission-refused !so friend", TAG],
      ]);
    });

    it("reports the follow refusal the same way when the retry lands on a saved !so that is off", async () => {
      const fixture = bot({ config: { shoutout: { audience: followersOnly }, commands: [command({ name: "so", response: "custom", enabled: false })] } });
      expect(await invoke(fixture, "so", "friend")).toEqual({ ok: true, outcome: { outcome: "permission-refused", platform: "twitch", command: "so" } });
      expect(rows(fixture).map((row) => [row.action, row.text, row.by])).toEqual([
        ["shoutout", "gate: follow — not following", TAG],
        ["invoke", "permission-refused !so friend", TAG],
      ]);
    });

    it("reports the follow refusal when the retry finds nothing else to run", async () => {
      const fixture = bot({ config: { shoutout: { audience: followersOnly } } });
      expect(await invoke(fixture, "so", "friend")).toEqual({ ok: true, outcome: { outcome: "permission-refused", platform: "twitch", command: "so" } });
    });

    it("runs a saved !so the retry finds, as the custom command it is", async () => {
      const fixture = bot({ config: { shoutout: { audience: followersOnly }, commands: [command({ name: "so", response: "custom for {touser}" })] } });
      expect(await invoke(fixture, "so", "friend")).toMatchObject({ outcome: { outcome: "fired", command: "so", kind: "custom", sent: ["custom for friend"] } });
      expect(rows(fixture).map((row) => [row.action, row.text, row.by])).toEqual([
        ["shoutout", "gate: follow — not following", TAG],
        ["command", "!so", TAG],
        ["invoke", "fired !so friend", TAG],
      ]);
    });

    it("reports a saved !so that can run as on cooldown when it is the one that is blocked", async () => {
      const fixture = bot({ config: { commands: [command({ name: "so", response: "custom", cooldownSec: 30 })] } });
      expect(await invoke(fixture, "so", "friend")).toMatchObject({ outcome: { outcome: "fired", kind: "custom" } });
      expect(await invoke(fixture, "so", "friend")).toMatchObject({ outcome: { outcome: "on-cooldown", command: "so" } });
    });

    it("reports a shoutout whose follow check Twitch could not answer as an engine error, and posts no notice", async () => {
      const noScope = bot({
        files: { "bot-tokens.json": twitchBotTokens({ scopes: ["user:read:chat", "user:write:chat", "user:bot", "moderator:manage:shoutouts"] }) },
        config: { shoutout: { audience: followersOnly } },
      });
      const refused = await invoke(noScope, "so", "friend");
      expect(refused).toMatchObject({ outcome: { outcome: "engine-error", command: "so" } });
      if (refused.ok) expect(refused.outcome.detail).toMatch(/follow scope is missing/);
      expect(noScope.twitchSays()).toEqual([]);
      expect(rows(noScope).map((row) => [row.action, row.text, row.by])).toEqual([
        ["shoutout", "gate: follow — follow scope missing", TAG],
        ["invoke", "engine-error !so friend — Twitch would not say whether the account follows, because the follow scope is missing.", TAG],
      ]);

      const failing = bot({
        config: { shoutout: { audience: followersOnly } },
        extra: (request) => (request.where === "api.twitch.tv/helix/channels/followers" ? json({}, 500) : undefined),
      });
      const unknown = await invoke(failing, "so", "friend");
      expect(unknown).toMatchObject({ outcome: { outcome: "engine-error" } });
      if (unknown.ok) expect(unknown.outcome.detail).toMatch(/could not say whether the account follows/);
      expect(failing.twitchSays()).toEqual([]);
    });

    it("a chatter still gets the notice when the same check cannot answer", async () => {
      const fixture = bot({
        files: { "bot-tokens.json": twitchBotTokens({ scopes: ["user:read:chat", "user:write:chat", "user:bot", "moderator:manage:shoutouts"] }) },
        config: { shoutout: { audience: followersOnly } },
      });
      const socket = await connectTwitch(fixture);
      socket.receive(twitchChat({ login: "ace", userId: "7", text: "!so friend" }));
      await until(() => fixture.twitchSays().length === 1, "notice");
      expect(fixture.twitchSays()).toEqual([FOLLOW_SCOPE_MESSAGE]);
    });
  });

  describe("chat filters on the synthetic line (Q2: check-only, refuse)", () => {
    it("refuses an argument a filter would catch, as its own outcome, and punishes nobody", async () => {
      const fixture = bot({
        config: {
          commands: [command({ name: "hug", response: "hugs {touser}" })],
          filters: {
            blacklist: [{ word: "badword", action: "ban", timeoutSec: 60 }],
            links: { enabled: true, action: "timeout", timeoutSec: 30 },
            caps: { enabled: true, minLength: 5, maxPercent: 60, action: "timeout", timeoutSec: 10 },
            symbols: { enabled: true, minLength: 5, maxPercent: 60, action: "timeout", timeoutSec: 10 },
          },
        },
      });
      const spies = moderationSpies(fixture.service);
      const cases = [
        ["badword", "blacklist"],
        ["see www.example.com now", "link"],
        ["HELLO THERE", "caps"],
        ["!!!!!?????", "symbols"],
      ] as const;
      for (const [args, filter] of cases) {
        expect(await invoke(fixture, "hug", args), args).toEqual({ ok: true, outcome: { outcome: "filter-refused", platform: "twitch", command: "hug", filter } });
      }
      expect(fixture.twitchSays()).toEqual([]);
      expectNoModeration(spies);
      expect(rows(fixture).map((row) => row.text)).toEqual([
        "filter-refused !hug badword — chat filter: blacklist",
        "filter-refused !hug see www.example.com now — chat filter: link",
        "filter-refused !hug HELLO THERE — chat filter: caps",
        "filter-refused !hug !!!!!????? — chat filter: symbols",
      ]);
      // A whitelisted word and a permitted login are not catches, and the command runs.
      const clean = bot({ config: { commands: [command({ name: "hug", response: "hugs {touser}" })], filters: { blacklist: [{ word: "badword", action: "ban", timeoutSec: 60 }], whitelist: ["badword"] } } });
      expect(await invoke(clean, "hug", "badword")).toMatchObject({ outcome: { outcome: "fired" } });
    });

    it("still punishes a chatter's line exactly as before", async () => {
      const fixture = bot({ config: { filters: { blacklist: [{ word: "badword", action: "ban", timeoutSec: 60 }], links: { enabled: true, action: "timeout", timeoutSec: 30 } } } });
      const socket = await connectTwitch(fixture);
      socket.receive(twitchChat({ login: "troll", userId: "666", text: "you BADWORD", messageId: "m1" }));
      await until(() => fixture.sent("api.twitch.tv/helix/moderation/bans", "POST").length === 1, "ban");
      socket.receive(twitchChat({ login: "troll", userId: "666", text: "visit https://spam.example now", messageId: "m2" }));
      await until(() => fixture.sent("api.twitch.tv/helix/moderation/bans", "POST").length === 2, "timeout");
      expect(fixture.sent("api.twitch.tv/helix/moderation/chat", "DELETE")).toHaveLength(2);
      expect(rows(fixture).map((row) => [row.action, row.user, row.by])).toEqual([
        ["ban", "troll", "filter"],
        ["timeout", "troll", "filter"],
      ]);
    });

    it("does not let the filter refusal reach the cooldown or the count", async () => {
      const fixture = bot({ config: { commands: [command({ name: "hug", response: "hugs", cooldownSec: 30 })], filters: { blacklist: [{ word: "badword", action: "ban", timeoutSec: 60 }] } } });
      expect(await invoke(fixture, "hug", "badword")).toMatchObject({ outcome: { outcome: "filter-refused" } });
      expect(await invoke(fixture, "hug")).toMatchObject({ outcome: { outcome: "fired" } });
      expect(readCommandCount(fixture)).toBe(1);
    });

    it("applies the filters only on the platforms they are set for", async () => {
      const { fixture } = await kickBot({
        config: { commands: [command({ name: "hug", response: "hugs", platforms: "all" })], filters: { blacklist: [{ word: "badword", action: "ban", timeoutSec: 60 }] } },
      });
      expect(await invoke(fixture, "hug", "badword", "twitch")).toMatchObject({ outcome: { outcome: "filter-refused" } });
      expect(await invoke(fixture, "hug", "badword", "kick")).toMatchObject({ outcome: { outcome: "fired", platform: "kick" } });
    });
  });

  describe("the account the bot posts as (Q1: that account, on every platform)", () => {
    function channelMode(): BotFixture {
      const fixture = bot({
        twitch: false,
        config: {
          accounts: { twitch: "channel", youtube: "bot" },
          commands: [command({ name: "hi", response: "hey {user}" }), command({ name: "hug", response: "hugs {touser}" }), command({ name: "mods", response: "s3cret", level: "mod" })],
        },
      });
      const desk = { ...twitchBotTokens({ accessToken: "desk-access-TESTTOKEN", userId: BROADCASTER_ID, login: CHANNEL }) } as never;
      fixture.service.setChannelTokenBridge({ loadTwitch: () => desk, saveTwitch: () => undefined, loadYoutube: () => null, saveYoutube: () => undefined });
      return fixture;
    }

    it("runs where the bot is set to post as the channel, and the reply posts under the channel's name", async () => {
      const fixture = channelMode();
      expect(await invoke(fixture, "hi")).toMatchObject({ outcome: { outcome: "fired", platform: "twitch", command: "hi", sent: [`hey ${CHANNEL}`] } });
      const reply = fixture.sent("api.twitch.tv/helix/chat/messages", "POST")[0];
      expect(JSON.parse(reply?.body ?? "{}")).toMatchObject({ sender_id: BROADCASTER_ID, message: `hey ${CHANNEL}` });
      expect(reply?.headers.authorization).toBe("Bearer desk-access-TESTTOKEN");
      // The synthetic line is the channel's own, so {touser} with no argument names the channel.
      expect(await invoke(fixture, "hug")).toMatchObject({ outcome: { sent: [`hugs ${CHANNEL}`] } });
      expect(rows(fixture).map((row) => [row.user, row.by])).toEqual([
        [CHANNEL, TAG],
        [CHANNEL, TAG],
        [CHANNEL, TAG],
        [CHANNEL, TAG],
      ]);
    });

    it("keeps the line's roles empty in channel mode: the channel's own standing is not borrowed", async () => {
      const fixture = channelMode();
      const spies = moderationSpies(fixture.service);
      expect(await invoke(fixture, "mods")).toEqual({ ok: true, outcome: { outcome: "permission-refused", platform: "twitch", command: "mods", needs: "mod" } });
      expect(await invoke(fixture, "timeout", "ace 5")).toMatchObject({ outcome: { outcome: "permission-refused", reason: "excluded-moderation" } });
      expect(await invoke(fixture, "quote", "add x")).toMatchObject({ outcome: { outcome: "permission-refused", command: "quote" } });
      expect(fixture.twitchSays()).toEqual([]);
      expectNoModeration(spies);
    });

    it("runs on Kick, where the channel account is the only account the bot has", async () => {
      const { fixture, send } = await kickBot({ config: { commands: [command({ name: "hi", response: "hey {user}", platforms: "all" })] } });
      expect(registryOf(fixture.service).get("kick")?.postingIdentity()).toEqual({ userId: "777", login: "kickchan" });
      expect(await invoke(fixture, "hi", "", "kick")).toMatchObject({ outcome: { outcome: "fired", platform: "kick", sent: ["hey kickchan"] } });
      expect(send).toHaveBeenCalledWith("hey kickchan");
      expect(rows(fixture).map((row) => row.user)).toEqual(["kickchan", "kickchan"]);
    });

    it("reads the follow standing of the posting account, and says so", async () => {
      // A followers-only !so asks whether the posting account follows. That is
      // inherent to running as that account with a viewer's permissions: the
      // account's real standing is read, never its rights.
      const followersOnly = { mods: false, vips: false, subscribers: false, followers: true, everyone: false };
      const follows = bot({
        config: { shoutout: { audience: followersOnly } },
        apis: { follows: { [BOT_USER_ID]: "2024-01-01T00:00:00Z" } },
      });
      expect(await invoke(follows, "so", "friend")).toMatchObject({ outcome: { outcome: "fired", kind: "built-in" } });
      const notFollowing = bot({ config: { shoutout: { audience: followersOnly } }, apis: { follows: {} } });
      expect(await invoke(notFollowing, "so", "friend")).toMatchObject({ outcome: { outcome: "permission-refused", command: "so" } });

      // {followage} with no name reads the posting account's follow age.
      const fixture = bot({
        apis: { follows: { [BOT_USER_ID]: "2024-01-01T00:00:00Z" } },
        config: { commands: [command({ name: "fa", response: "since {followage}" })] },
      });
      fixture.apis.users[BOT_LOGIN] = { id: BOT_USER_ID, login: BOT_LOGIN, display_name: BOT_LOGIN, created_at: "2015-01-01T00:00:00Z" };
      expect(await invoke(fixture, "followage")).toMatchObject({ outcome: { outcome: "fired", sent: [expect.stringMatching(/^clericbot has been following for/)] } });
    });
  });

  describe("engine errors", () => {
    it("reports a reply that did not post, and the cooldown stays spent as it does for a chat line", async () => {
      const fixture = bot({
        config: { commands: [command({ name: "hello", response: "Hi", cooldownSec: 30 })] },
        extra: (request) => (request.where === "api.twitch.tv/helix/chat/messages" && request.method === "POST" ? json({ message: "boom" }, 500) : undefined),
      });
      const result = await invoke(fixture, "hello");
      expect(result).toMatchObject({ ok: true, outcome: { outcome: "engine-error", platform: "twitch", command: "hello" } });
      if (result.ok) expect(result.outcome.detail).toMatch(/^The reply did not post: /);
      // The send was tried once and the reply is not reported as posted.
      expect(fixture.sent("api.twitch.tv/helix/chat/messages", "POST")).toHaveLength(1);
      expect(result.ok && result.outcome.sent).toBeUndefined();
      expect(rows(fixture).map((row) => [row.action, row.by])).toEqual([["command", TAG], ["error", TAG], ["invoke", TAG]]);
      expect(await invoke(fixture, "hello")).toMatchObject({ outcome: { outcome: "on-cooldown" } });
    });

    it("reports a failure before the engine decided, and one that interrupted the steps after it", async () => {
      const undecided = bot();
      const twitch = registryOf(undecided.service).get("twitch");
      if (!twitch) throw new Error("No Twitch platform.");
      vi.spyOn(twitch, "factsFor").mockRejectedValue(new Error("Helix is down."));
      const first = await invoke(undecided, "nope");
      expect(first).toMatchObject({ outcome: { outcome: "engine-error", command: "nope" } });
      if (first.ok) expect(first.outcome.detail).toMatch(/^The bot could not decide the command: Helix is down\./);

      const interrupted = bot({
        config: { shoutout: { audience: { mods: false, vips: false, subscribers: false, followers: false, everyone: true } }, commands: [command({ name: "fa", response: "{followage}" })] },
      });
      const platform = registryOf(interrupted.service).get("twitch");
      if (!platform) throw new Error("No Twitch platform.");
      const lookups = platform.builtinLookup.bind(platform);
      vi.spyOn(platform, "builtinLookup").mockImplementation((kind, login, speaker, by) =>
        kind === "shoutout" ? Promise.reject(new Error("lookup exploded.")) : lookups(kind, login, speaker, by),
      );
      const shout = await invoke(interrupted, "so", "friend");
      expect(shout).toMatchObject({ outcome: { outcome: "engine-error", command: "so" } });
      if (shout.ok) expect(shout.outcome.detail).toMatch(/^The command ran but the bot could not finish it: lookup exploded\./);
      expect(interrupted.twitchSays()).toEqual([]);
    });

    it("never throws for anything the engine decided", async () => {
      const fixture = bot({ config: { commands: [command({ name: "hello", response: "Hi" })] } });
      const outcomes = await Promise.all([
        invoke(fixture, "hello"),
        invoke(fixture, "nope"),
        invoke(fixture, "hello", ""),
        invoke(fixture, "quote", "add x"),
      ]);
      for (const outcome of outcomes) expect(isBotInvokeResult(outcome)).toBe(true);
    });
  });

  describe("the bot could not take the line", () => {
    it("answers with the posting path's own reason, and writes no row", async () => {
      const missing = bot({ twitch: false });
      expect(await invoke(missing, "hello")).toEqual({ ok: false, reason: "no-account" });
      expect(await invoke(missing, "hello", "", "kick")).toEqual({ ok: false, reason: "platform-off" });
      const noChannel = bot({ config: { broadcasterId: "" } });
      expect(await invoke(noChannel, "hello")).toEqual({ ok: false, reason: "cannot-send" });
      const ready = bot();
      ready.stop();
      expect(await invoke(ready, "hello")).toEqual({ ok: false, reason: "bot-stopped" });
      for (const fixture of [missing, noChannel]) expect(rows(fixture)).toEqual([]);
    });
  });

  describe("the guard against borrowed permission", () => {
    const decision = (patch: Partial<BotDecision>): BotDecision => ({ ...emptyDecision({ messageId: "m", userId: BOT_USER_ID, login: BOT_LOGIN, displayName: BOT_LOGIN, text: "!x", roles: [] }), ...patch });

    it("flags a decision that moderates, grants a link permit, or changes the quotes", () => {
      const memory = emptyMemory();
      expect(elevationLeak(decision({}), memory)).toBeNull();
      expect(elevationLeak(decision({ deleteMessage: true }), memory)).toMatch(/acts on a viewer or a message/);
      expect(elevationLeak(decision({ timeoutSec: 10 }), memory)).toMatch(/acts on a viewer or a message/);
      expect(elevationLeak(decision({ ban: true }), memory)).toMatch(/acts on a viewer or a message/);
      expect(elevationLeak(decision({ unban: true }), memory)).toMatch(/acts on a viewer or a message/);
      expect(elevationLeak(decision({ quotes: [] }), memory)).toMatch(/changes the quotes/);
      // A link permit is the one effect applied while the engine decides. Reading the leak takes it back at once.
      memory.permits.set("ace", Date.now() + 60_000);
      expect(elevationLeak(decision({ permitLogin: "ace", permitSec: 60 }), memory)).toMatch(/grants a link permit/);
      expect(memory.permits.has("ace")).toBe(false);
    });

    it("holds every level above everyone on an empty role list", () => {
      expect(levelAllows("everyone", [])).toBe(true);
      for (const level of ["sub", "vip", "mod", "broadcaster"] as const) expect(levelAllows(level, [])).toBe(false);
    });

    it("is one gate, at the top of settlement: before the follow check, the lookup, the count, the quotes, and the send", () => {
      const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../packages/bot/src/service.ts"), "utf8");
      const start = source.indexOf("async invokeCommand(");
      const end = source.indexOf("\n  }", start);
      const body = source.slice(start, end);
      const gate = body.indexOf("elevationLeak(decision, this.memory)");
      expect(gate).toBeGreaterThan(body.indexOf("origin: \"synthetic\""));
      for (const later of ["gateShoutoutFollow", "this.settle(", "this.execute("]) {
        expect(body.indexOf(later), later).toBeGreaterThan(gate);
      }
      // The retry's decision passes the same gate before any of those steps run.
      const retryGate = body.indexOf("elevationLeak(decision, this.memory)", gate + 1);
      expect(retryGate).toBeGreaterThan(body.indexOf("settled.decision"));
      expect(retryGate).toBeLessThan(body.indexOf("this.settle("));
    });

    it("sets the synthetic origin and the check-only filter mode in the entry and in the follow-gate retry, and nowhere else", () => {
      const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../packages/bot/src");
      const places: Record<string, string[]> = { origin: [], filters: [] };
      const walk = (folder: string): void => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
          const full = path.join(folder, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name.endsWith(".ts")) {
            const text = fs.readFileSync(full, "utf8");
            for (const _match of text.matchAll(/origin:\s*"synthetic"/g)) places.origin?.push(path.relative(dir, full));
            for (const _match of text.matchAll(/filters:\s*"check-only-refuse"/g)) places.filters?.push(path.relative(dir, full));
          }
        }
      };
      walk(dir);
      expect(places.origin?.sort()).toEqual(["bot-chat.ts", "service.ts"]);
      expect(places.filters?.sort()).toEqual(["bot-chat.ts", "service.ts"]);
    });

    it("builds the tag from the label the desk sent, and scrubs it again", () => {
      expect(syntheticTag("Cursor")).toBe("synthetic:Cursor");
      expect(syntheticTag("  Multi\nLine  Bot \u0000")).toBe("synthetic:Multi Line Bot");
      expect(syntheticTag("x".repeat(100))).toBe(`synthetic:${"x".repeat(80)}`);
      expect(syntheticTag("   ")).toBe("synthetic:");
      expect(syntheticTag("<b>\u007f")).toBe("synthetic:<b>");
    });
  });

  it("hands {random.chatter} the pool a chat line would get, and never adds the bot to it", async () => {
    const fixture = bot({ config: { commands: [command({ name: "pick", response: "picks {random.chatter}" })] } });
    // Nobody has chatted yet.
    expect(await invoke(fixture, "pick")).toMatchObject({ outcome: { sent: ["picks someone"] } });
    const socket = await connectTwitch(fixture);
    socket.receive(twitchChat({ login: "ace", userId: "7", text: "hi all", name: "Ace" }));
    await settle(60);
    expect(await invoke(fixture, "pick")).toMatchObject({ outcome: { sent: ["picks Ace"] } });
    // The posting account is not a chatter, on any platform.
    const { fixture: kick } = await kickBot({ config: { commands: [command({ name: "pick", response: "picks {random.chatter}", platforms: "all" })] } });
    await invoke(kick, "pick", "", "kick");
    expect(await invoke(kick, "pick", "", "kick")).toMatchObject({ outcome: { sent: ["picks someone"] } });
  });

  it("does not count the synthetic line toward timers, run a chat hook, or leave a chatter behind", async () => {
    const fixture = bot({
      config: {
        commands: [command({ name: "hello", response: "Hi" })],
        hooks: [{ name: "reader", trigger: "hello", url: "https://hooks.example/in", secret: "", enabled: true, reply: "chat", cooldownSec: 0, userCooldownSec: 0 }],
      },
    });
    await connectTwitch(fixture);
    await until(() => fixture.sent("api.twitch.tv/helix/eventsub/subscriptions").length === 1, "subscription");
    await invoke(fixture, "hello");
    await settle(60);
    expect(fixture.twitchSays()).toEqual(["Hi"]);
    expect(fixture.sent("hooks.example/in")).toEqual([]);
    expect(rows(fixture).some((row) => row.action === "hook")).toBe(false);
  });
});

function readCommandCount(fixture: BotFixture): number {
  return fixture.service.snapshot(0).commands[0]?.count ?? -1;
}

/** The engine folds a name the way splitCommand does: lower case, no `!`, letters, digits, and underscores. */
function folded(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 40);
}

describe("the bot's HTTP route", () => {
  interface Reply {
    status: number;
    headers: http.IncomingHttpHeaders;
    json: { error?: string; ok?: boolean; outcome?: BotInvokeOutcome; reason?: string };
  }

  function call(port: number, options: { path: string; body?: unknown; auth?: string; cookie?: string; method?: string }): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
      const method = options.method ?? "POST";
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path: options.path,
          headers: { Host: `localhost:${port}`, ...(method === "GET" ? {} : { "Content-Type": "application/json" }), ...(options.auth ? { Authorization: options.auth } : {}), ...(options.cookie ? { Cookie: options.cookie } : {}) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, json: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Reply["json"] }));
        },
      );
      req.on("error", reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  /** A portal session for a moderator of the channel. */
  async function portalCookie(port: number): Promise<string> {
    const login = await call(port, { path: "/portal/login", method: "GET" });
    const state = new URL(String(login.headers.location)).searchParams.get("state") ?? "";
    const oauth = String(login.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
    const ok = await call(port, { path: `/portal/callback?code=c&state=${state}`, cookie: oauth, method: "GET" });
    return String(ok.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
  }

  async function serve(options: Parameters<typeof createBot>[0] = {}): Promise<{ fixture: BotFixture; port: number; auth: string }> {
    const fixture = bot({
      ...options,
      extra: (request) => {
        if (request.where === "id.twitch.tv/oauth2/token" && new URLSearchParams(request.body).get("grant_type") === "authorization_code") {
          return json({ access_token: "portal-access-TESTTOKEN" });
        }
        if (request.where === "api.twitch.tv/helix/users" && !request.query.get("login")) {
          return json({ data: [{ id: "8", login: "coolmod", display_name: "CoolMod" }] });
        }
        if (request.where === "api.twitch.tv/helix/moderation/channels") {
          return json({ data: request.query.get("user_id") === "8" ? [{ broadcaster_id: BROADCASTER_ID, broadcaster_login: CHANNEL }] : [] });
        }
        return undefined;
      },
    });
    const server = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => CLIENT_ID, fetchImpl: fixture.fetchImpl });
    servers.push(server);
    return { fixture, port: server.port, auth: `Bearer ${fixture.service.apiKey()}` };
  }

  it("answers the desk's call with the outcome, for the admin key only", async () => {
    const { fixture, port, auth } = await serve({ config: { commands: [command({ name: "hello", response: "Hi" })] } });
    const body: BotInvokeInput = { platform: "twitch", command: "hello", args: "", by: "Cursor" };
    const ok = await call(port, { path: "/api/command-invoke", body, auth });
    expect(ok.status).toBe(200);
    expect(ok.json.outcome).toMatchObject({ outcome: "fired", command: "hello", kind: "custom", sent: ["Hi"] });
    expect(rows(fixture).at(-1)?.by).toBe("synthetic:Cursor");
    expect((await call(port, { path: "/api/command-invoke", body, auth: "Bearer wrong" })).status).toBe(401);
    // An exact path, not a portal one: a moderator's browser session is never served this route.
    expect((await call(port, { path: "/portal/api/command-invoke", body, auth })).status).toBe(401);
    const moderator = await portalCookie(port);
    expect((await call(port, { path: "/portal/api/command-invoke", body, cookie: moderator })).status).toBe(404);
    expect(fixture.twitchSays()).toEqual(["Hi"]);
  });

  it("refuses a malformed body with a 400 and runs nothing", async () => {
    const { fixture, port, auth } = await serve({ config: { commands: [command({ name: "hello", response: "Hi" })] } });
    for (const body of [
      { platform: "twitch", command: "hello" },
      { platform: "twitch", command: 5, by: "Cursor" },
      { platform: "twitch", by: "Cursor" },
      { platform: "twitch", command: "hello", args: ["x"], by: "Cursor" },
      { command: "hello", by: "Cursor" },
    ]) {
      expect((await call(port, { path: "/api/command-invoke", body, auth })).status).toBe(400);
    }
    expect(fixture.twitchSays()).toEqual([]);
    expect(rows(fixture)).toEqual([]);
    expect((await call(port, { path: "/api/command-invoke", body: { platform: "kick", command: "hello", by: "Cursor" }, auth })).json).toEqual({ ok: false, reason: "platform-off" });
  });
});
