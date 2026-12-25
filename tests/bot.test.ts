import { describe, expect, it } from "vitest";
import {
  decideChat,
  defaultBotFile,
  emptyMemory,
  expandTemplate,
  portalBase,
  validateBotServerUrl,
  type BotCommand,
  type BotFile,
  type BotFilters,
  type ChatLine,
} from "../packages/bot/src/model";
import { channelIdFromJwt, importStreamElements } from "../packages/bot/src/se";
import { chatSubscription, parseChatFrame } from "../packages/bot/src/twitch";

const facts = { title: "Ranked", game: "Valorant", uptime: "2h", followage: "400d" };

function line(text: string, roles: ChatLine["roles"] = ["everyone"]): ChatLine {
  return { messageId: "m1", userId: "7", login: "ace", displayName: "Ace", text, roles };
}

function file(patch: Partial<BotFile> = {}): BotFile {
  return { ...defaultBotFile(), channelLogin: "examplechannel", broadcasterId: "42", ...patch };
}

describe("bot commands, filters, and variables", () => {
  it("answers a command with variables and blocks the cooldown", () => {
    const data = file({
      commands: [
        {
          id: "so",
          name: "so",
          response: "Go see {touser}. {user} used this {count} times. {game} / {random:a|b}",
          enabled: true,
          cooldownSec: 30,
          userCooldownSec: 0,
          level: "everyone",
          aliases: [],
          count: 3,
          platforms: "twitch",
        },
      ],
    });
    const memory = emptyMemory();
    const first = decideChat(data, memory, line("!so coolmod"), 1_000, facts, "bot");
    expect(first.say[0]).toContain("Go see coolmod");
    expect(first.say[0]).toContain("Ace used this 4 times");
    expect(first.say[0]).toContain("Valorant");
    expect(first.countCommandId).toBe("so");
    const second = decideChat(data, memory, line("!so coolmod"), 2_000, facts, "bot");
    expect(second.say).toEqual([]);
  });

  it("shouts out a link, a reply, and a VIP when that option is on", () => {
    const data = file();
    const memory = emptyMemory();
    const link = decideChat(data, memory, line("!so https://twitch.tv/Other", ["everyone", "mod"]), 1_000, facts, "bot");
    expect(link.lookup).toEqual({ kind: "shoutout", login: "other" });
    const reply = decideChat(data, memory, { ...line("!so", ["everyone", "broadcaster"]), replyLogin: "guest" }, 1_000, facts, "bot");
    expect(reply.lookup).toEqual({ kind: "shoutout", login: "guest" });
    expect(decideChat(data, memory, line("!so ace", ["everyone", "vip"]), 1_000, facts, "bot").lookup).toBeNull();
    const vips = file({
      shoutout: { ...defaultBotFile().shoutout, audience: { mods: true, vips: true, subscribers: false, followers: false, everyone: false } },
    });
    expect(decideChat(vips, emptyMemory(), line("!so ace", ["everyone", "vip"]), 1_000, facts, "bot").lookup).toEqual({
      kind: "shoutout",
      login: "ace",
    });
    const followers = file({
      shoutout: { ...defaultBotFile().shoutout, audience: { mods: false, vips: false, subscribers: false, followers: true, everyone: false } },
    });
    expect(decideChat(followers, emptyMemory(), line("!so ace", ["everyone"]), 1_000, facts, "bot").lookup).toEqual({
      kind: "shoutout",
      login: "ace",
      followerId: "7",
    });
    const subs = file({
      shoutout: { ...defaultBotFile().shoutout, audience: { mods: false, vips: false, subscribers: true, followers: false, everyone: false } },
    });
    expect(decideChat(subs, emptyMemory(), line("!so ace", ["everyone", "sub"]), 1_000, facts, "bot").lookup).toEqual({
      kind: "shoutout",
      login: "ace",
    });
    expect(decideChat(subs, emptyMemory(), line("!so ace", ["everyone", "vip"]), 1_000, facts, "bot").lookup).toBeNull();
  });

  it("enforces user level, links, blacklist, and permit", () => {
    const data = file({
      filters: {
        ...defaultBotFile().filters,
        links: { enabled: true, action: "timeout", timeoutSec: 15, exemptRegulars: true },
        blacklist: [{ word: "slur", action: "ban", timeoutSec: 60 }],
      },
      commands: [
        {
          id: "modonly",
          name: "modonly",
          response: "secret",
          enabled: true,
          cooldownSec: 0,
          userCooldownSec: 0,
          level: "mod",
          aliases: [],
          count: 0,
          platforms: "twitch",
        },
      ],
    });
    const memory = emptyMemory();
    expect(decideChat(data, memory, line("!modonly"), 1_000, facts, "bot").say).toEqual([]);
    expect(decideChat(data, memory, line("!modonly", ["everyone", "mod"]), 1_000, facts, "bot").say).toEqual(["secret"]);
    const link = decideChat(data, memory, line("look https://evil.example"), 1_000, facts, "bot");
    expect(link.deleteMessage).toBe(true);
    expect(link.timeoutSec).toBe(15);
    const banned = decideChat(data, memory, line("a slur here"), 1_000, facts, "bot");
    expect(banned.ban).toBe(true);
    const permit = decideChat(data, memory, line("!permit ace 30", ["everyone", "mod"]), 1_000, facts, "bot");
    expect(permit.permitLogin).toBe("ace");
    const allowed = decideChat(data, memory, line("now https://example.com is fine"), 2_000, facts, "bot");
    expect(allowed.deleteMessage).toBe(false);
  });

  it("expands followage and uptime without printing secrets", () => {
    expect(expandTemplate("live {uptime} {followage}", { user: "Ace", touser: "", count: "1", randomPool: "", facts })).toBe("live 2h 400d");
  });
});

describe("counter commands", () => {
  function counterCommand(patch: Partial<BotCommand> = {}): BotCommand {
    return {
      id: "deaths",
      name: "deaths",
      response: "{count} deaths",
      enabled: true,
      cooldownSec: 30,
      userCooldownSec: 0,
      level: "everyone",
      aliases: [],
      count: 3,
      counter: true,
      platforms: "twitch",
      ...patch,
    };
  }

  function counterFile(patch: Partial<BotCommand> = {}): BotFile {
    return file({ commands: [counterCommand(patch)] });
  }

  it("views the current count and changes nothing", () => {
    const decision = decideChat(counterFile(), emptyMemory(), line("!deaths"), 1_000, facts, "bot");
    expect(decision.say[0]).toBe("3 deaths");
    expect(decision.countCommandId).toBeNull();
    expect(decision.counterSet).toBeNull();
  });

  it("increments from a mod with +", () => {
    const decision = decideChat(counterFile(), emptyMemory(), line("!deaths +", ["everyone", "mod"]), 1_000, facts, "bot");
    expect(decision.say[0]).toBe("4 deaths");
    expect(decision.counterSet).toEqual({ id: "deaths", value: 4 });
    expect(decision.countCommandId).toBeNull();
  });

  it("decrements, and stays at 0", () => {
    expect(decideChat(counterFile(), emptyMemory(), line("!deaths -", ["everyone", "mod"]), 1_000, facts, "bot").counterSet).toEqual({
      id: "deaths",
      value: 2,
    });
    expect(decideChat(counterFile({ count: 0 }), emptyMemory(), line("!deaths -", ["everyone", "mod"]), 1_000, facts, "bot").counterSet).toEqual({
      id: "deaths",
      value: 0,
    });
  });

  it("sets with = 5 or =5, and clamps a negative to 0", () => {
    expect(decideChat(counterFile(), emptyMemory(), line("!deaths = 5", ["everyone", "mod"]), 1_000, facts, "bot").counterSet).toEqual({
      id: "deaths",
      value: 5,
    });
    expect(decideChat(counterFile(), emptyMemory(), line("!deaths =5", ["everyone", "mod"]), 1_000, facts, "bot").counterSet).toEqual({
      id: "deaths",
      value: 5,
    });
    expect(decideChat(counterFile(), emptyMemory(), line("!deaths = -3", ["everyone", "mod"]), 1_000, facts, "bot").counterSet).toEqual({
      id: "deaths",
      value: 0,
    });
  });

  it("refuses a non-mod adjustment with permission-refused and changes nothing", () => {
    const reports: { outcome: string; command: string; kind?: string; needs?: string }[] = [];
    const decision = decideChat(counterFile(), emptyMemory(), line("!deaths +"), 1_000, facts, "bot", "twitch", {
      report: (report) => reports.push(report),
    });
    expect(decision.counterSet).toBeNull();
    expect(decision.say).toEqual([]);
    expect(reports).toEqual([expect.objectContaining({ outcome: "permission-refused", command: "deaths", kind: "custom", needs: "mod" })]);
  });

  it("applies an adjustment while on cooldown, and refuses a view during cooldown", () => {
    const data = counterFile();
    const memory = emptyMemory();
    decideChat(data, memory, line("!deaths"), 1_000, facts, "bot");
    const adjusted = decideChat(data, memory, line("!deaths +", ["everyone", "mod"]), 1_100, facts, "bot");
    expect(adjusted.counterSet).toEqual({ id: "deaths", value: 4 });
    const view = decideChat(data, memory, line("!deaths"), 1_100, facts, "bot");
    expect(view.say).toEqual([]);
    expect(view.counterSet).toBeNull();
  });

  it("does not adjust a keyword-fired + suffix", () => {
    const data = file({ commands: [counterCommand({ keywords: ["deaths"] })] });
    const decision = decideChat(data, emptyMemory(), line("deaths +"), 1_000, facts, "bot");
    expect(decision.say[0]).toBe("3 deaths");
    expect(decision.counterSet).toBeNull();
  });
});

describe("portal address", () => {
  it("uses localhost for Twitch and keeps a public override", () => {
    expect(portalBase("", 4788)).toBe("http://localhost:4788");
    expect(portalBase("https://bot.example.com/", 4788)).toBe("https://bot.example.com");
    expect(validateBotServerUrl("https://stream-cleric.fly.dev/portal")).toBe("https://stream-cleric.fly.dev");
    expect(() => validateBotServerUrl("http://example.com")).toThrow(/https/);
  });
});

describe("streamelements import", () => {
  it("maps commands and timers and reads the channel id from a JWT payload", () => {
    const imported = importStreamElements(
      [{ command: "!hello", response: "Hi ${user}", cooldown: { global: 8, user: 20 }, accessLevel: 250, aliases: ["hi"], count: 4, enabled: true, _id: "abc" }],
      [{ name: "plug", messages: ["Watch {title}"], onlineInterval: 900, chatLines: 3, enabled: true }],
    );
    expect(imported.commands[0]).toMatchObject({ name: "hello", cooldownSec: 8, userCooldownSec: 20, level: "sub", count: 4 });
    expect(imported.timers[0]).toMatchObject({ name: "plug", intervalSec: 900, minChatLines: 3, message: "Watch {title}" });
    const payload = Buffer.from(JSON.stringify({ channel: "a".repeat(24) })).toString("base64url");
    expect(channelIdFromJwt(`header.${payload}.sig`)).toBe("a".repeat(24));
    expect(channelIdFromJwt("not a jwt")).toBe("");
  });
});

describe("regulars and filter exemptions", () => {
  const regCommand = (level: "regular" | "sub" = "regular"): BotCommand => ({
    id: "reg",
    name: "reg",
    response: "welcome",
    enabled: true,
    cooldownSec: 0,
    userCooldownSec: 0,
    level,
    aliases: [],
    count: 0,
    platforms: "twitch",
  });

  it("lets a regular fire a regular-level command, and a sub too", () => {
    const data = file({ regulars: ["ace"], commands: [regCommand()] });
    // login "ace" is on the list, so the engine reads it as a regular.
    expect(decideChat(data, emptyMemory(), line("!reg"), 1_000, facts, "bot").say).toEqual(["welcome"]);
    // A sub satisfies a regular requirement by rank.
    expect(decideChat(data, emptyMemory(), line("!reg", ["everyone", "sub"]), 1_000, facts, "bot").say).toEqual(["welcome"]);
  });

  it("does not let an everyone-user fire a regular-level command", () => {
    const data = file({ regulars: ["ace"], commands: [regCommand()] });
    expect(decideChat(data, emptyMemory(), { ...line("!reg"), login: "stranger" }, 1_000, facts, "bot").say).toEqual([]);
  });

  it("does not let a regular fire a sub-level command", () => {
    const data = file({ regulars: ["ace"], commands: [regCommand("sub")] });
    expect(decideChat(data, emptyMemory(), line("!reg"), 1_000, facts, "bot").say).toEqual([]);
  });

  function exemptFile(patch: Partial<BotFilters> = {}): BotFile {
    return file({
      regulars: ["ace"],
      filters: {
        ...defaultBotFile().filters,
        links: { enabled: true, action: "timeout", timeoutSec: 15, exemptRegulars: true },
        caps: { enabled: true, minLength: 10, maxPercent: 80, action: "timeout", timeoutSec: 30, exemptRegulars: true },
        blacklist: [{ word: "slur", action: "ban", timeoutSec: 60 }],
        ...patch,
      },
    });
  }

  it("does not punish a regular for a link, a blocked word, or an all-caps line by default", () => {
    const data = exemptFile();
    expect(decideChat(data, emptyMemory(), line("look https://example.com"), 1_000, facts, "bot").deleteMessage).toBe(false);
    expect(decideChat(data, emptyMemory(), line("a slur here"), 1_000, facts, "bot").ban).toBe(false);
    expect(decideChat(data, emptyMemory(), line("ALL CAPS YELLING"), 1_000, facts, "bot").deleteMessage).toBe(false);
  });

  it("punishes a non-regular the same way with the exemption on", () => {
    const data = exemptFile();
    const stranger = { ...line("look https://example.com"), login: "stranger" };
    expect(decideChat(data, emptyMemory(), stranger, 1_000, facts, "bot").deleteMessage).toBe(true);
  });

  it("punishes a regular whose exemption is turned off", () => {
    const data = exemptFile({ links: { enabled: true, action: "timeout", timeoutSec: 15, exemptRegulars: false } });
    expect(decideChat(data, emptyMemory(), line("look https://example.com"), 1_000, facts, "bot").deleteMessage).toBe(true);
  });

  it("punishes a regular for a blocked word when the blacklist exemption is off", () => {
    const data = exemptFile({ blacklistExemptRegulars: false });
    expect(decideChat(data, emptyMemory(), line("a slur here"), 1_000, facts, "bot").ban).toBe(true);
  });

  it("keeps a mod exempt from everything", () => {
    const data = exemptFile({ links: { enabled: true, action: "timeout", timeoutSec: 15, exemptRegulars: false }, blacklistExemptRegulars: false });
    const mod = line("look https://example.com a slur here", ["everyone", "mod"]);
    expect(decideChat(data, emptyMemory(), mod, 1_000, facts, "bot").deleteMessage).toBe(false);
  });
});

describe("twitch chat subscription", () => {
  it("parses an EventSub chat message and builds the subscription body", () => {
    const raw = JSON.stringify({
      metadata: { message_type: "notification", subscription_type: "channel.chat.message" },
      payload: {
        event: {
          broadcaster_user_id: "42",
          chatter_user_id: "7",
          chatter_user_login: "ace",
          chatter_user_name: "Ace",
          message_id: "m1",
          message: { text: "hello" },
          badges: [{ set_id: "moderator" }],
        },
      },
    });
    const frame = parseChatFrame(raw);
    expect(frame.kind).toBe("chat");
    if (frame.kind === "chat") {
      expect(frame.line.roles).toContain("mod");
      expect(frame.broadcasterId).toBe("42");
    }
    expect(chatSubscription("session", "42", "99")).toMatchObject({
      type: "channel.chat.message",
      condition: { broadcaster_user_id: "42", user_id: "99" },
    });
  });
});
