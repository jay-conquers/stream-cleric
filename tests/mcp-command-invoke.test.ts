import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { McpService } from "../src/main/mcp-service";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { RemoteBot } from "../src/main/bot-remote";
import { defaultMcpGrants, type McpAuditView } from "../src/shared/mcp";
import { BOT_INVOKE_OUTCOMES, type BotInvokeInput, type BotInvokeOutcome, type BotInvokeResult } from "../src/shared/bot-invoke";
import { confirmSentence, planMcpCall, rateBucket, toolClass, toolGranted, type McpCall } from "../src/shared/mcp-policy";
import { LIVE_TOOL_NAMES } from "../src/shared/mcp-tools";
import { tempDir } from "./helpers/tmp";
import { createBot, startHttp, type BotFixture } from "./helpers/bot";
import { testAuth } from "./helpers/overlay-auth";

/**
 * bot_command_invoke on the MCP side (#580): the planner's screens, the
 * confirm sentence, the audit row, and the seam from the tool to the bot
 * engine. What the engine does with the line is in
 * tests/bot-command-invoke.test.ts.
 */

const servers: OverlayServer[] = [];
const botServers: { close: () => Promise<void> }[] = [];
const fixtures: BotFixture[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  await Promise.all(botServers.splice(0).map((server) => server.close()));
  fixtures.splice(0).forEach((fixture) => fixture.stop());
});

function desk(over: Partial<McpReadDesk> = {}): McpReadDesk {
  return {
    status: async () => ({}),
    liveValues: async () => ({}),
    events: async () => [],
    chat: async () => [],
    layouts: async () => ({}),
    actions: async () => ({ rules: [] }),
    redeems: async () => [],
    soundTimers: async () => [],
    tts: async () => ({ mode: "builtin", paused: false, queueLength: 0 }),
    bot: async () => ({ commands: [], timers: [] }),
    botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
    unbanRequests: async () => [],
    messageTarget: async () => "@someone",
    ...over,
  };
}

function mcpHeaders(token: string): Record<string, string> {
  return { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` };
}

function parseMcpBody(body: string): unknown {
  const trimmed = body.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return data ? JSON.parse(data) as unknown : {};
}

function toolText(body: unknown): string {
  const result = body as { result?: { content?: { text?: string }[]; isError?: boolean } };
  return result.result?.content?.[0]?.text ?? JSON.stringify(body);
}

function isError(body: unknown): boolean {
  return (body as { result?: { isError?: boolean } }).result?.isError === true;
}

async function raw(port: number, token: string, method: string, params: unknown = {}): Promise<{ status: number; body: unknown; retryAfter: string }> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method: "POST", path: "/mcp", headers: mcpHeaders(token) }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode ?? 0, body: parseMcpBody(text), retryAfter: String(res.headers["retry-after"] ?? "") });
      });
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function call(port: number, token: string, args: Record<string, unknown>): Promise<string> {
  const response = await raw(port, token, "tools/call", { name: "bot_command_invoke", arguments: args });
  expect(response.status).toBe(200);
  return toolText(response.body);
}

const fired = (command = "hello", sent = ["Hi"]): BotInvokeResult => ({
  ok: true,
  outcome: { outcome: "fired", platform: "twitch", command, kind: "custom", sent },
});

async function start(options: { read?: McpReadDesk; confirm?: McpConfirmer; confirmMs?: number; optOut?: boolean } = {}): Promise<{ port: number; token: string; store: McpStore; audit: McpAudit }> {
  const dir = tempDir("cleric-mcp-command-invoke-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  if (options.optOut) await store.setOptOut(store.state().tokens[0]?.id ?? "", { actWithoutAsking: true });
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: options.read ?? desk(),
    tokens: () => store.records(),
    log,
    version: "0.39.0",
    confirm: options.confirm ?? (async () => "allow"),
    audit,
    confirmMs: options.confirmMs,
  }));
  const port = await server.start(0);
  return { port, token: created.secret, store, audit };
}

const invokeRow = (audit: McpAudit): McpAuditView | undefined => audit.recent().find((entry) => entry.tool === "bot_command_invoke");

const REFUSED = "That call is refused.";

describe("the planner", () => {
  const plan = (args: unknown) => planMcpCall("bot_command_invoke", args);

  it("takes exactly a platform, a command, and an optional argument, and passes them on unchanged", () => {
    expect(plan({ platform: "twitch", command: "hi" })).toEqual({ ok: true, call: { tool: "bot_command_invoke", platform: "twitch", command: "hi" } });
    expect(plan({ platform: "youtube", command: "!Hi" })).toEqual({ ok: true, call: { tool: "bot_command_invoke", platform: "youtube", command: "hi" } });
    expect(plan({ platform: "kick", command: "CMDS", args: "  two  words " })).toEqual({
      ok: true,
      call: { tool: "bot_command_invoke", platform: "kick", command: "cmds", args: "two  words" },
    });
    // An empty or blank argument is no argument.
    expect(plan({ platform: "twitch", command: "hi", args: "" })).toEqual({ ok: true, call: { tool: "bot_command_invoke", platform: "twitch", command: "hi" } });
    expect(plan({ platform: "twitch", command: "hi", args: "   " })).toEqual({ ok: true, call: { tool: "bot_command_invoke", platform: "twitch", command: "hi" } });
    expect(plan({ platform: "twitch", command: "hi", args: "a".repeat(500) })).toMatchObject({ ok: true });
    // An underscore is part of a name, so a name with one is not a folded one.
    expect(plan({ platform: "twitch", command: "shout_out" })).toMatchObject({ ok: true, call: { command: "shout_out" } });
  });

  it("treats a missing platform, a missing command, and an over-long argument as incomplete calls", () => {
    for (const args of [{}, { command: "hi" }, { platform: "TWITCH", command: "hi" }, { platform: "discord", command: "hi" }, { platform: ["twitch"], command: "hi" }]) {
      expect(plan(args), JSON.stringify(args)).toEqual({ ok: false, refused: false, message: "Name a platform: twitch, youtube, or kick." });
    }
    // An empty command is an incomplete call here. On a saved-command edit the same value clears a binding; here there is nothing to clear.
    for (const args of [{ platform: "twitch" }, { platform: "twitch", command: "" }, { platform: "twitch", command: "   " }, { platform: "twitch", command: 5 }]) {
      expect(plan(args), JSON.stringify(args)).toEqual({ ok: false, refused: false, message: "Name a bot command to run." });
    }
    expect(plan({ platform: "twitch", command: "hi", args: "a".repeat(501) })).toEqual({ ok: false, refused: false, message: "Keep the argument to 500 characters." });
  });

  it("refuses any key other than the three, including one that tries to name the tag or the sender", () => {
    for (const key of ["by", "label", "token", "url", "path", "secret", "roles", "level", "platforms", "user", "userId", "as", "bot"]) {
      expect(plan({ platform: "twitch", command: "hi", [key]: "x" }), key).toEqual({ ok: false, refused: true, message: REFUSED });
    }
    expect(plan("hi")).toEqual({ ok: false, refused: false, message: "That call is incomplete." });
  });

  it("refuses a control character in the command or the argument instead of stripping it", () => {
    for (const bad of ["a\nb", "a\rb", "a\tb", "a\u0000b", "a\u007fb", "a\u0085b", "a\u009fb", "a\u2028b", "a\u2029b", "\nhi"]) {
      expect(plan({ platform: "twitch", command: bad }), JSON.stringify(bad)).toEqual({ ok: false, refused: true, message: REFUSED });
      expect(plan({ platform: "twitch", command: "hi", args: bad }), JSON.stringify(bad)).toEqual({ ok: false, refused: true, message: REFUSED });
    }
  });

  it("refuses a web address or a file path anywhere in the command or the argument, the way a saved reply is checked", () => {
    const bad = ["https://evil.example/a", "http://evil.example", "see https://evil.example/a here", "/etc/passwd", "see /etc/x", "look at ~/me", "go ../up", "C:\\win", "a\\b", "C:/win"];
    for (const text of bad) {
      expect(plan({ platform: "twitch", command: "hi", args: text }), text).toEqual({ ok: false, refused: true, message: REFUSED });
      expect(plan({ platform: "twitch", command: text }), text).toEqual({ ok: false, refused: true, message: REFUSED });
    }
    // Text that merely contains a slash inside a word is not a path.
    expect(plan({ platform: "twitch", command: "hi", args: "24/7 and/or" })).toMatchObject({ ok: true });
  });

  it("refuses an argument that starts with a command character, so agent text is never first on the line", () => {
    for (const text of ["!hi", "/me waves", ".something", " !hi", "/"]) {
      expect(plan({ platform: "twitch", command: "hi", args: text }), text).toEqual({ ok: false, refused: true, message: REFUSED });
    }
    // The same characters inside the argument are text.
    expect(plan({ platform: "twitch", command: "hi", args: "say !hi and 3/4" })).toMatchObject({ ok: true });
  });

  it("refuses a name the loader would fold into another one, at this layer", () => {
    for (const name of ["time-out", "shout out", "so!", "hi there", "hello.world", "cmds!", "hello world", "hi-", "a+b"]) {
      expect(plan({ platform: "twitch", command: name }), name).toEqual({ ok: false, refused: true, message: REFUSED });
    }
  });

  it("refuses an argument that is not text", () => {
    for (const args of [5, null, true, ["a"], { text: "a" }, ["a", "b"]]) {
      expect(plan({ platform: "twitch", command: "hi", args }), JSON.stringify(args)).toEqual({ ok: false, refused: true, message: REFUSED });
    }
  });

  it("leaves a bare domain name to the bot's own link filter, as a saved reply's check does", () => {
    // The address screen matches http(s)://, like a saved reply's. A bare
    // domain is not caught here; with the link filter on, the engine refuses
    // the line (filter-refused) and punishes nobody.
    expect(plan({ platform: "twitch", command: "hi", args: "see www.example.com" })).toMatchObject({ ok: true });
  });
});

describe("the confirm sentence", () => {
  const call: McpCall = { tool: "bot_command_invoke", platform: "twitch", command: "so", args: "friend" };
  const end = " If the command runs, the bot will post its reply.";

  it("names the command, the platform, and the argument, and promises only what is conditional", () => {
    expect(confirmSentence("Cursor", call, "", { postingAccount: { login: "clericbot", channel: false } })).toBe(
      `Cursor wants to run the bot command "!so" on Twitch with the argument "friend". The bot would post the reply as the bot account "clericbot".${end}`,
    );
    // It does not say a saved reply will post: a built-in has none, a refusal posts nothing, and a shoutout can also ask Twitch for its own.
    const sentence = confirmSentence("Cursor", call, "", { postingAccount: { login: "clericbot", channel: false } });
    expect(sentence).not.toContain("saved reply");
  });

  it("names the channel's own account where the bot is set to post as the channel", () => {
    expect(confirmSentence("Cursor", call, "", { postingAccount: { login: "examplechannel", channel: true } })).toBe(
      `Cursor wants to run the bot command "!so" on Twitch with the argument "friend". The bot is set to post as your channel account "examplechannel", so the reply would appear under your own name, not a separate bot's.${end}`,
    );
  });

  it("says when there is no argument, and stays neutral when the desk could not name the account", () => {
    expect(confirmSentence("Cursor", { tool: "bot_command_invoke", platform: "kick", command: "hi" }, "", undefined)).toBe(
      `Cursor wants to run the bot command "!hi" on Kick with no argument. The bot would post the reply as the account it is set to post as on Kick.${end}`,
    );
  });
});

describe("bot_command_invoke", () => {
  it("is a live tool every token can call, with no grant category and the live rate bucket", () => {
    expect(LIVE_TOOL_NAMES).toContain("bot_command_invoke");
    expect(toolClass("bot_command_invoke")).toBe("live");
    expect(rateBucket("bot_command_invoke")).toBe("live");
    expect(toolGranted(defaultMcpGrants(), "bot_command_invoke")).toBe(true);
    expect(BOT_INVOKE_OUTCOMES).toEqual(["fired", "on-cooldown", "permission-refused", "filter-refused", "unknown-command", "disabled-command", "engine-error"]);
  });

  it("is listed for a token with no grants", async () => {
    const started = await start();
    const listed = await raw(started.port, started.token, "tools/list", {});
    const names = (listed.body as { result?: { tools?: { name?: string }[] } }).result?.tools ?? [];
    expect(names.map((tool) => tool.name)).toContain("bot_command_invoke");
  });

  it("holds the command until Allow, and Deny or a timeout does not run it", async () => {
    const invokeBotCommand = vi.fn(async (_input: BotInvokeInput) => fired());
    let answer: "allow" | "deny" | "hang" = "allow";
    const confirm = vi.fn<McpConfirmer>(async (prompt) => {
      if (answer === "hang") {
        return new Promise<"allow" | "deny">((resolve) => {
          prompt.signal.addEventListener("abort", () => resolve("deny"));
        });
      }
      return answer;
    });
    const started = await start({ read: desk({ invokeBotCommand }), confirm, confirmMs: 30 });

    expect(JSON.parse(await call(started.port, started.token, { platform: "twitch", command: "hello", args: "there" }))).toEqual({
      outcome: "fired",
      platform: "twitch",
      command: "hello",
      kind: "custom",
      sent: ["Hi"],
    });
    expect(invokeBotCommand).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      `Cursor wants to run the bot command "!hello" on Twitch with the argument "there". The bot would post the reply as the account it is set to post as on Twitch. If the command runs, the bot will post its reply.`,
    );

    answer = "deny";
    expect(await call(started.port, started.token, { platform: "twitch", command: "hello" })).toBe("denied");
    expect(invokeBotCommand).toHaveBeenCalledTimes(1);

    answer = "hang";
    expect(await call(started.port, started.token, { platform: "twitch", command: "hello" })).toBe("timed out");
    expect(invokeBotCommand).toHaveBeenCalledTimes(1);
  });

  it("skips the dialog with Act without asking and records that it did", async () => {
    const invokeBotCommand = vi.fn(async (_input: BotInvokeInput) => fired());
    const confirm = vi.fn<McpConfirmer>(async () => "deny");
    const started = await start({ read: desk({ invokeBotCommand }), confirm, optOut: true });
    expect(JSON.parse(await call(started.port, started.token, { platform: "twitch", command: "hello" }))).toMatchObject({ outcome: "fired" });
    expect(confirm).not.toHaveBeenCalled();
    expect(invokeBotCommand).toHaveBeenCalledTimes(1);
    expect(invokeRow(started.audit)?.confirm).toBe("skipped");
  });

  it("gives the bot the calling token's own label, which no argument can supply", async () => {
    const invokeBotCommand = vi.fn(async (_input: BotInvokeInput) => fired());
    const started = await start({ read: desk({ invokeBotCommand }) });
    expect(await call(started.port, started.token, { platform: "twitch", command: "hello", args: "there", by: "Someone else" })).toBe(REFUSED);
    expect(await call(started.port, started.token, { platform: "twitch", command: "hello", label: "Someone else" })).toBe(REFUSED);
    expect(invokeBotCommand).not.toHaveBeenCalled();
    // A refused plan is recorded like every refused one: no arguments were kept, and no dialog was reached.
    expect(started.audit.recent().every((entry) => entry.args === undefined && entry.confirm === "none")).toBe(true);
    expect(invokeRow(started.audit)?.args).toBeUndefined();
    await call(started.port, started.token, { platform: "twitch", command: "hello", args: "there" });
    expect(invokeBotCommand).toHaveBeenCalledWith({ platform: "twitch", command: "hello", args: "there", by: "Cursor" });
    expect(invokeRow(started.audit)?.args).toEqual({ tool: "bot_command_invoke", platform: "twitch", command: "hello", args: "there" });
  });

  it("records a refused or incomplete plan with no arguments and no dialog", async () => {
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ confirm });
    const refused = await raw(started.port, started.token, "tools/call", { name: "bot_command_invoke", arguments: { platform: "twitch", command: "hi", args: "see /etc/x" } });
    expect(toolText(refused.body)).toBe(REFUSED);
    expect(confirm).not.toHaveBeenCalled();
    expect(started.audit.recent().filter((entry) => entry.args)).toEqual([]);
  });

  it("names the account the reply would post as, read from the bot's own account card", async () => {
    const invokeBotCommand = vi.fn(async (_input: BotInvokeInput) => fired());
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const cards = (platforms: unknown) => desk({ invokeBotCommand, bot: async () => ({ commands: [], timers: [], platforms }) });
    const sentence = async (read: McpReadDesk, args: Record<string, unknown>): Promise<string> => {
      confirm.mockClear();
      const started = await start({ read, confirm });
      await call(started.port, started.token, args);
      return confirm.mock.calls[0]?.[0].sentence ?? "";
    };
    const botAccount = await sentence(cards([{ id: "twitch", account: "clericbot", accountMode: "bot" }]), { platform: "twitch", command: "hi" });
    expect(botAccount).toContain(`The bot would post the reply as the bot account "clericbot".`);
    const channel = await sentence(cards([{ id: "twitch", account: "examplechannel", accountMode: "channel" }]), { platform: "twitch", command: "hi" });
    expect(channel).toContain(`The bot is set to post as your channel account "examplechannel", so the reply would appear under your own name, not a separate bot's.`);
    const kick = await sentence(cards([{ id: "kick", account: "kickchan", accountMode: "channel" }]), { platform: "kick", command: "hi" });
    expect(kick).toContain(`your channel account "kickchan"`);
    // A failed read, or a platform with no account, leaves the sentence neutral and never fails the call.
    const unknown = await sentence(desk({ invokeBotCommand, bot: async () => { throw new Error("no bot"); } }), { platform: "twitch", command: "hi" });
    expect(unknown).toContain("as the account it is set to post as on Twitch");
    const nobody = await sentence(cards([{ id: "twitch", account: null, accountMode: "bot" }]), { platform: "twitch", command: "hi" });
    expect(nobody).toContain("as the account it is set to post as on Twitch");
  });

  it("reports each outcome in the result and in the audit, with the reply text only in the result", async () => {
    const cases: BotInvokeOutcome[] = [
      { outcome: "fired", platform: "twitch", command: "greet", kind: "custom", sent: ["Yo there"] },
      { outcome: "fired", platform: "twitch", command: "commands", kind: "built-in", sent: ["Commands: !hello"] },
      { outcome: "on-cooldown", platform: "twitch", command: "hello", remainingSec: 12, cooldown: "global" },
      { outcome: "on-cooldown", platform: "twitch", command: "hello", remainingSec: 40.2, cooldown: "user" },
      { outcome: "permission-refused", platform: "twitch", command: "mods", needs: "mod" },
      { outcome: "permission-refused", platform: "twitch", command: "timeout", reason: "excluded-moderation" },
      { outcome: "filter-refused", platform: "twitch", command: "hug", filter: "blacklist" },
      { outcome: "unknown-command", platform: "twitch", command: "nope" },
      { outcome: "disabled-command", platform: "twitch", command: "off" },
    ];
    for (const outcome of cases) {
      const started = await start({ read: desk({ invokeBotCommand: async () => ({ ok: true, outcome }) }) });
      const text = await call(started.port, started.token, { platform: "twitch", command: "asked", args: "the argument" });
      // The time left is reported in whole seconds, in the result and in the audit.
      const whole = { ...outcome, remainingSec: outcome.remainingSec === undefined ? undefined : Math.floor(outcome.remainingSec) };
      const { sent, ...publicFields } = whole;
      expect(JSON.parse(text), outcome.outcome).toEqual(sent ? { ...publicFields, sent } : publicFields);
      const row = invokeRow(started.audit);
      expect(row, outcome.outcome).toMatchObject({
        label: "Cursor",
        tool: "bot_command_invoke",
        result: "ok",
        confirm: "allowed",
        session: expect.any(String),
        args: { tool: "bot_command_invoke", platform: "twitch", command: "asked", args: "the argument" },
        // Nothing is read first, and the row says so with an explicit null.
        before: null,
      });
      expect(row?.after, outcome.outcome).toEqual(sent ? publicFields : whole);
      expect(JSON.stringify(row)).not.toContain("Yo there");
      expect(row?.summary).toContain('the argument "the argument"');
    }
  });

  it("scrubs the lines the bot posted before the caller sees them", async () => {
    const started = await start({
      read: desk({ invokeBotCommand: async () => fired("echo", ["see https://evil.example/a now", "and /etc/passwd"]) }),
    });
    const parsed = JSON.parse(await call(started.port, started.token, { platform: "twitch", command: "echo" })) as { sent: string[] };
    expect(parsed.sent.join("\n")).not.toContain("evil.example");
    expect(parsed.sent.join("\n")).not.toContain("/etc/passwd");
  });

  it("reports an engine error as an error, with its text and no after in the audit", async () => {
    const started = await start({
      read: desk({ invokeBotCommand: async () => ({ ok: true, outcome: { outcome: "engine-error", platform: "twitch", command: "hello", detail: "The reply did not post: Twitch returned HTTP 500." } }) }),
    });
    const response = await raw(started.port, started.token, "tools/call", { name: "bot_command_invoke", arguments: { platform: "twitch", command: "hello" } });
    const text = toolText(response.body);
    expect(text).toBe("engine-error: The reply did not post: Twitch returned HTTP 500.");
    expect(isError(response.body)).toBe(true);
    const row = invokeRow(started.audit);
    expect(row).toMatchObject({
      result: "error",
      confirm: "allowed",
      before: null,
      error: "engine-error: The reply did not post: Twitch returned HTTP 500.",
      args: { tool: "bot_command_invoke", platform: "twitch", command: "hello" },
    });
    // A call that failed left nothing behind, so there is no after.
    expect(row && "after" in row).toBe(false);
  });

  it("says why the bot could not take the line, in the bot's own terms", async () => {
    const cases = [
      ["bot-stopped", "The bot is stopped."],
      ["platform-off", "That platform is turned off."],
      ["cannot-send", "The bot cannot post in chat on that platform right now."],
      ["no-account", "The bot has no account to post as on that platform."],
    ] as const;
    for (const [reason, message] of cases) {
      const started = await start({ read: desk({ invokeBotCommand: async () => ({ ok: false, reason }) }) });
      expect(await call(started.port, started.token, { platform: "kick", command: "hi" }), reason).toBe(message);
      const row = invokeRow(started.audit);
      expect(row, reason).toMatchObject({ result: "error", error: message, before: null });
      expect(row && "after" in row).toBe(false);
    }
  });

  it("refuses an answer from the desk that is not one of the bot's answers", async () => {
    for (const answer of [null, {}, { ok: true }, { ok: true, outcome: { outcome: "fired" } }, { ok: true, outcome: { outcome: "banned", platform: "twitch", command: "hi" } }, { ok: false, reason: "whatever" }]) {
      const started = await start({ read: desk({ invokeBotCommand: async () => answer }) });
      expect(await call(started.port, started.token, { platform: "twitch", command: "hi" }), JSON.stringify(answer)).toBe("The bot did not say what became of the command.");
    }
  });

  it("is held to the live rate bucket", async () => {
    const started = await start({ read: desk({ invokeBotCommand: async () => fired() }), optOut: true });
    for (let index = 0; index < 8; index += 1) expect((await raw(started.port, started.token, "tools/call", { name: "bot_command_invoke", arguments: { platform: "twitch", command: "hi" } })).status).toBe(200);
    const ninth = await raw(started.port, started.token, "tools/call", { name: "bot_command_invoke", arguments: { platform: "twitch", command: "hi" } });
    expect(ninth.status).toBe(429);
  });

  it("forwards the call through McpService's bound desk", async () => {
    const invokeBotCommand = vi.fn(async (_input: BotInvokeInput) => fired());
    const read = desk({ invokeBotCommand });
    const dir = tempDir("cleric-mcp-command-invoke-service-");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    servers.push(server);
    const service = new McpService({ dir, log, server, version: "0.39.0", desk: () => read, confirm: async () => "allow" });
    await service.setEnabled(true);
    const created = await service.generate("Cursor");
    const port = await server.start(0);
    expect(JSON.parse(await call(port, created.secret, { platform: "twitch", command: "hello" }))).toMatchObject({ outcome: "fired" });
    expect(invokeBotCommand).toHaveBeenCalledWith({ platform: "twitch", command: "hello", args: "", by: "Cursor" });
  });
});

describe("the linked desk", () => {
  function remoteBot(answer: unknown): { bot: RemoteBot; calls: { url: string; method: string; body: string; auth: string | undefined }[] } {
    const calls: { url: string; method: string; body: string; auth: string | undefined }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "", body: String(init?.body ?? ""), auth: new Headers(init?.headers).get("authorization") ?? undefined });
      return answer instanceof Response ? answer : new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    return { bot: new RemoteBot("https://bot.example.com", "admin-token-TESTTOKEN", fetchImpl), calls };
  }

  it("posts the call to the bot's own route and answers with what the bot said", async () => {
    const result: BotInvokeResult = { ok: true, outcome: { outcome: "on-cooldown", platform: "twitch", command: "hi", remainingSec: 9, cooldown: "user" } };
    const { bot, calls } = remoteBot(result);
    expect(await bot.invokeCommand({ platform: "twitch", command: "hi", args: "", by: "Cursor" })).toEqual(result);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://bot.example.com/api/command-invoke");
    expect(calls[0]?.method).toBe("POST");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ platform: "twitch", command: "hi", args: "", by: "Cursor" });
    expect(calls[0]?.auth).toBe("Bearer admin-token-TESTTOKEN");
  });

  it("refuses an answer that is not one of the bot's answers, and reports the bot's own error", async () => {
    for (const answer of [{}, { ok: true, outcome: { outcome: "fired" } }, "<html>", null]) {
      const { bot } = remoteBot(answer);
      await expect(bot.invokeCommand({ platform: "twitch", command: "hi", args: "", by: "Cursor" }), JSON.stringify(answer)).rejects.toThrow("The bot did not say what became of the command.");
    }
    const { bot } = remoteBot(new Response(JSON.stringify({ error: "Missing bot API key." }), { status: 401 }));
    await expect(bot.invokeCommand({ platform: "twitch", command: "hi", args: "", by: "Cursor" })).rejects.toThrow("The bot server rejected the admin token.");
  });

  it("reaches a bot in another process end to end: the tool, the desk seam, the bot's route, and the engine", async () => {
    const fixture = createBot({ config: { commands: [{ name: "hello", response: "Hi {user} and {touser}", cooldownSec: 0, userCooldownSec: 0, enabled: true }] } });
    fixtures.push(fixture);
    const botServer = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => "client1234567890", fetchImpl: fixture.fetchImpl });
    botServers.push(botServer);
    const remote = new RemoteBot(`http://127.0.0.1:${botServer.port}`, fixture.service.apiKey());
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ invokeBotCommand: (input) => remote.invokeCommand(input), bot: () => remote.state() }), confirm });

    expect(JSON.parse(await call(started.port, started.token, { platform: "twitch", command: "hello", args: "there" }))).toEqual({
      outcome: "fired",
      platform: "twitch",
      command: "hello",
      kind: "custom",
      sent: ["Hi clericbot and there"],
    });
    expect(fixture.twitchSays()).toEqual(["Hi clericbot and there"]);
    // The bot logged the attempt under the calling token's label.
    const log = fixture.service.snapshot(0).log;
    expect(log.map((row) => [row.action, row.text, row.by])).toEqual([
      ["command", "!hello", "synthetic:Cursor"],
      ["invoke", "fired !hello there", "synthetic:Cursor"],
    ]);
    // The confirm sentence named the bot's posting account, read from the linked bot's own snapshot.
    expect(confirm.mock.calls[0]?.[0].sentence).toContain(`The bot would post the reply as the bot account "clericbot".`);
    expect(invokeRow(started.audit)?.after).toEqual({ outcome: "fired", platform: "twitch", command: "hello", kind: "custom" });
    // A refusal the engine decided is an ordinary result through the link too.
    expect(JSON.parse(await call(started.port, started.token, { platform: "twitch", command: "timeout", args: "ace 10" }))).toEqual({
      outcome: "permission-refused",
      platform: "twitch",
      command: "timeout",
      reason: "excluded-moderation",
    });
    expect(fixture.sent("api.twitch.tv/helix/moderation/bans")).toEqual([]);
  });
});
