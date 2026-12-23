import type { IncomingMessage, ServerResponse } from "node:http";
import { readBodyBuffer } from "./http-body";
import { jsonObject } from "../shared/record";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  ASK_TOOL_NAMES,
  MCP_RESOURCES,
  READ_TOOL_NAMES,
  redactActions,
  redactBot,
  redactChat,
  redactEvents,
  redactLayouts,
  redactLiveValues,
  redactRedeems,
  redactSoundTimers,
  redactStatus,
  redactTts,
  readToolDescription,
  type ReadToolName,
} from "../shared/mcp-tools";
import { defaultMcpGrants, defaultMcpOptOut, MCP_BODY_MAX, MCP_INSTRUCTIONS, type McpGrants, type McpOptOut, type McpTokenRecord } from "../shared/mcp";
import {
  confirmationSkipped,
  confirmSentence,
  MCP_CONFIRM_MS,
  planMcpCall,
  rateBucket,
  toolClass,
  toolGranted,
  visibleToolNames,
  type McpCall,
} from "../shared/mcp-policy";
import { redactError } from "../shared/redact";
import { scrubPublicText } from "../shared/event-frame";
import { AskBoard } from "./ask-board";
import type { Logger } from "./logger";
import { McpAudit, type McpAuditConfirm, type McpAuditDetail, type McpAuditRecord } from "./mcp-audit";
import { AskSessions } from "./mcp-sessions";
import { McpGuardLock, McpRateLimit } from "./mcp-limit";
import { matchingToken } from "./mcp-store";
import type { OverlayServer } from "./server";

const MCP_PATH = "/mcp";
const MCP_METHODS = ["GET", "POST", "DELETE"] as const;
const requestContext = new AsyncLocalStorage<McpRequestContext>();

export interface McpConfirmPrompt {
  sentence: string;
  signal: AbortSignal;
}

export type McpConfirmer = (prompt: McpConfirmPrompt) => Promise<"allow" | "deny">;

export interface McpReadDesk {
  status(): unknown | Promise<unknown>;
  liveValues(): unknown | Promise<unknown>;
  events(): unknown | Promise<unknown>;
  chat(): unknown | Promise<unknown>;
  layouts(): unknown | Promise<unknown>;
  actions(): unknown | Promise<unknown>;
  redeems(): unknown | Promise<unknown>;
  soundTimers(): unknown | Promise<unknown>;
  tts(): unknown | Promise<unknown>;
  bot(): unknown | Promise<unknown>;
  audit(): unknown | Promise<unknown>;
  soundTimerTest?(id: string): Promise<unknown>;
  ttsSkip?(): Promise<unknown>;
  alertSkip?(): Promise<unknown>;
  alertClear?(): Promise<unknown>;
  chatSend?(text: string, platforms: readonly string[]): Promise<unknown>;
  layoutShow?(layoutId: string): Promise<unknown>;
  redeemTest?(rewardId: string): Promise<unknown>;
  actionTrigger?(ruleId: string): Promise<unknown>;
  moderate?(command: { action: string; messageId: string; seconds?: number }): Promise<unknown>;
  streamUpdate?(request: unknown): Promise<unknown>;
  redeemDelete?(rewardId: string): Promise<unknown>;
  commandDelete?(id: string): Promise<unknown>;
  timerDelete?(id: string): Promise<unknown>;
  messageTarget?(messageId: string): Promise<unknown> | string;
  /** Present on a test double. The handler does not call it. layout_show uses layoutShow only. */
  obs?: { request: (method: string, params?: unknown) => Promise<unknown> };
}

interface McpRequestContext {
  token: McpTokenRecord;
  confirm: McpConfirmer;
  audit: McpAudit | null;
  guard: McpGuardLock;
  confirmMs: number;
  /** The audit session id every record made for this request carries. */
  session: string;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const READERS: Record<Exclude<ReadToolName, "audit_recent">, (desk: McpReadDesk) => Promise<unknown>> = {
  status_read: async (desk) => redactStatus(await desk.status()),
  live_values_read: async (desk) => redactLiveValues(await desk.liveValues()),
  events_recent: async (desk) => redactEvents(await desk.events()),
  chat_recent: async (desk) => redactChat(await desk.chat()),
  layouts_list: async (desk) => redactLayouts(await desk.layouts()),
  actions_list: async (desk) => redactActions(await desk.actions()),
  redeems_list: async (desk) => redactRedeems(await desk.redeems()),
  sound_timers_list: async (desk) => redactSoundTimers(await desk.soundTimers()),
  tts_status: async (desk) => redactTts(await desk.tts()),
  bot_state_read: async (desk) => redactBot(await desk.bot()),
};

const WRITE_DESCRIPTIONS: Record<McpCall["tool"], string> = {
  sound_timer_test: "Play a saved sound timer in the app. The overlay does not hear it.",
  tts_skip: "Skip the speech line that is playing.",
  alert_skip: "Skip the alert the overlay is playing.",
  alert_clear: "Clear the overlay alert queue.",
  chat_send: "Post a line through the bot on the named platforms. Confirmed in the app unless this token opts out.",
  layout_show: "Show a saved overlay layout. This does not change the OBS program scene.",
  redeem_test: "Run the redeem Test path, which can play on the overlay.",
  action_trigger: "Run one saved action rule now. A webhook, chat, or alert step runs when that rule has it.",
  moderate_delete: "Delete one chat message the desk already has.",
  moderate_timeout: "Time out the author of one chat message.",
  moderate_ban: "Ban the author of one chat message.",
  moderate_unban: "Unban the author of one chat message. YouTube only lifts a ban this session created.",
  stream_update: "Update the stream title, Twitch category, or Twitch tags.",
  redeem_delete: "Delete a channel redeem.",
  command_delete: "Delete a saved bot command.",
  timer_delete: "Delete a saved bot timer.",
};

const noArgs = fromJsonSchema<Record<string, never>>({ type: "object", properties: {} });
const anyArgs = fromJsonSchema<Record<string, unknown>>({ type: "object", additionalProperties: true });
const replyArgs = fromJsonSchema<{ questionId?: string; text?: string }>({
  type: "object",
  properties: {
    questionId: { type: "string" },
    text: { type: "string" },
  },
  required: ["questionId", "text"],
  additionalProperties: true,
});

/**
 * Loopback handler. It does not call listen.
 * A missing token and a wrong token answer 401 with the same empty JSON body.
 * Tokens without the Ask grant stay stateless. A token with the Ask grant can
 * open a session; its GET is the question stream. Tool calls with no session id
 * still run. Live and guarded calls wait on the confirmer. The default confirmer denies.
 */
export function createMcpRouteHandler(options: {
  desk: McpReadDesk;
  tokens: () => readonly { digest: string; id?: string; label?: string; grants?: McpGrants; optOut?: McpOptOut }[];
  log: Logger;
  version: string;
  confirm?: McpConfirmer;
  audit?: McpAudit | null;
  confirmMs?: number;
  now?: () => number;
  board?: AskBoard;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const confirm = options.confirm ?? (async () => "deny" as const);
  const audit = options.audit ?? null;
  const confirmMs = options.confirmMs ?? MCP_CONFIRM_MS;
  const limit = new McpRateLimit(options.now);
  const guard = new McpGuardLock();
  const board = options.board ?? new AskBoard();
  const sessions = new AskSessions({
    now: options.now,
    board,
    openServer: (token) => buildServer(options.desk, options.version, board, token.grants),
  });
  const sessionOf = sessionIds(sessions);
  const handler = createMcpHandler(
    () => buildServer(options.desk, options.version, board),
    {
      legacy: "stateless",
      maxRequestBodySize: MCP_BODY_MAX,
      onerror: (error) => options.log.error("mcp request failed", { message: error.message }),
    },
  );
  const node = toNodeHandler(handler, {
    maxRequestBodySize: MCP_BODY_MAX,
    onerror: (error) => options.log.error("mcp request failed", { message: error.message }),
  });
  let refused = 0;
  return async (req, res) => {
    if (req.url) req.url = stripTokenQuery(req.url);
    const presented = bearer(headerString(req.headers.authorization));
    delete req.headers.authorization;
    const token = tokenRecord(matchingToken(presented, options.tokens()));
    if (!token) {
      refused += 1;
      options.log.warn("mcp auth refused", { refused });
      sendJson(res, 401, {});
      return;
    }
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "DELETE" && !(token.grants.ask && headerString(req.headers["mcp-session-id"]))) {
      sendJson(res, 200, {});
      return;
    }
    const session = sessionOf(token, headerString(req.headers["mcp-session-id"]));
    let parsed: unknown;
    if (method !== "GET" && method !== "HEAD") {
      const body = await readBodyBuffer(req, MCP_BODY_MAX);
      if (body === null) {
        sendJson(res, 413, {});
        return;
      }
      if (body.length > 0) {
        try {
          parsed = JSON.parse(body.toString("utf8")) as unknown;
        } catch {
          parsed = undefined;
        }
      }
    }
    const call = rpcCall(parsed);
    if (call && call.method === "tools/call" && toolClass(call.name) === "ask" && token.grants.ask !== true) {
      sendToolError(res, call.id, "");
      return;
    }
    if (call && call.method === "tools/call" && screened(token, call.name)) {
      const planned = planMcpCall(call.name, call.args);
      if (!planned.ok) {
        // Validation refused these arguments, so the record keeps none of them.
        await audit?.record({
          label: token.label,
          tool: call.name,
          summary: planned.message,
          result: "error",
          confirm: "none",
          session,
        });
        sendToolError(res, call.id, planned.message);
        return;
      }
    }
    const bucket = call ? countedBucket(token, call.method, call.name) : null;
    if (bucket) {
      const slot = limit.take(token.id, bucket);
      if (!slot.ok) {
        // No call was planned, so there are no arguments to keep.
        await audit?.record({
          label: token.label,
          tool: call?.name || "read",
          summary: "rate limit",
          result: "error",
          confirm: "none",
          session,
        });
        sendJson(res, 429, {}, { "Retry-After": String(slot.retryAfter) });
        return;
      }
    }
    const context: McpRequestContext = { token, confirm, audit, guard, confirmMs, session };
    await requestContext.run(context, async () => {
      if (token.grants.ask && sessions.wants(req, parsed)) {
        await sessions.handle(req, res, parsed, token);
        return;
      }
      await node(req, res, parsed);
    });
  };
}

/**
 * Audit session ids for one route handler.
 *
 * The transport is stateless: a request carries nothing that ties it to the
 * request before it, so "one token, one app run" is the finest honest boundary
 * this server can draw. A token is handed one id the first time it calls
 * during this handler's life, every later call in that life reuses it, and
 * each token is handed its own, so a run reads as one story per token and
 * two tokens never share an id. When a token with the Ask grant works inside
 * a real MCP session, that session's id replaces the run id for the calls
 * inside it, because there the transport does give a finer boundary.
 */
function sessionIds(ask: Pick<AskSessions, "live">): (token: McpTokenRecord, mcpSession: string) => string {
  const byToken = new Map<string, string>();
  return (token, mcpSession) => {
    if (mcpSession && ask.live(mcpSession, token.id)) return mcpSession;
    let id = byToken.get(token.id);
    if (!id) {
      id = randomUUID();
      byToken.set(token.id, id);
    }
    return id;
  };
}

/** Register /mcp while the switch is on. While it is off the path is the usual 404. */
export function syncMcpRoute(
  server: OverlayServer,
  enabled: boolean,
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): void {
  for (const method of MCP_METHODS) server.dropRoute(method, MCP_PATH);
  if (!enabled) return;
  for (const method of MCP_METHODS) {
    server.registerRoute(method, MCP_PATH, (req, res) => handler(req, res));
  }
}

function buildServer(desk: McpReadDesk, version: string, board: AskBoard, grants = requestContext.getStore()?.token.grants ?? defaultMcpGrants()): McpServer {
  const server = new McpServer(
    { name: "stream-cleric", version },
    { instructions: MCP_INSTRUCTIONS },
  );
  for (const name of visibleToolNames(grants)) {
    if ((ASK_TOOL_NAMES as readonly string[]).includes(name)) {
      registerAskTool(server, board, name);
      continue;
    }
    if ((READ_TOOL_NAMES as readonly string[]).includes(name)) {
      server.registerTool(
        name,
        { description: readToolDescription(name as ReadToolName), inputSchema: noArgs },
        async () => toolResult(readTool(desk, name as ReadToolName)),
      );
      continue;
    }
    server.registerTool(
      name,
      { description: WRITE_DESCRIPTIONS[name as McpCall["tool"]], inputSchema: anyArgs },
      async (args) => {
        const planned = planMcpCall(name, args ?? {});
        if (!planned.ok) return fail(planned.message);
        const ctx = requestContext.getStore();
        if (!ctx) return fail("That call failed.");
        return runWrite(desk, ctx, planned.call);
      },
    );
  }
  for (const resource of MCP_RESOURCES) {
    server.registerResource(
      resource.name,
      resource.uri,
      { mimeType: "application/json" },
      async (uri) => {
        const value = await readTool(desk, resource.tool);
        return {
          contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(value) }],
        };
      },
    );
  }
  return server;
}

function registerAskTool(server: McpServer, board: AskBoard, name: string): void {
  if (name === "ask_pending") {
    server.registerTool(
      name,
      {
        description: "Questions offered to this token that are still unanswered. Each row has a question id, display name, platform, the question, and the persona name. There is no user id.",
        inputSchema: noArgs,
      },
      async () => ok({ questions: board.pending() }),
    );
    return;
  }
  server.registerTool(
    name,
    {
      description: "Answer one offered question. The text is the answer and nothing else. The first reply for that id wins.",
      inputSchema: replyArgs,
    },
    async (args) => {
      const questionId = typeof args?.questionId === "string" ? args.questionId.trim() : "";
      const text = typeof args?.text === "string" ? args.text.trim() : "";
      if (!questionId || !text) return fail("That call is incomplete.");
      const result = board.reply(questionId, text);
      if (!result.ok) return fail(result.message);
      return ok({ questionId });
    },
  );
}

async function readTool(desk: McpReadDesk, name: ReadToolName): Promise<unknown> {
  if (name === "audit_recent") return requestContext.getStore()?.audit?.recent() ?? [];
  return READERS[name](desk);
}

async function runWrite(desk: McpReadDesk, ctx: McpRequestContext, call: McpCall): Promise<ToolResult> {
  const kind = toolClass(call.tool);
  let held = false;
  if (kind === "guarded") {
    if (!ctx.guard.tryEnter(ctx.token.id)) {
      const message = call.tool.startsWith("moderate_")
        ? "another moderation call is in progress."
        : "another guarded call is in progress.";
      await ctx.audit?.record(writeRecord(ctx, call, message, { result: "error", confirm: "none" }));
      return fail(message);
    }
    held = true;
  }
  try {
    const target = await messageTarget(desk, call);
    const sentence = confirmSentence(ctx.token.label, call, target);
    let confirmField: McpAuditConfirm = "none";
    if (kind === "live" || kind === "guarded") {
      if (confirmationSkipped(ctx.token.optOut, call.tool)) {
        confirmField = "skipped";
      } else {
        const answer = await waitForConfirm(ctx.confirm, sentence, ctx.confirmMs);
        if (answer !== "allow") {
          const result = answer === "timeout" ? "timed out" : "denied";
          await ctx.audit?.record(writeRecord(ctx, call, sentence, { result, confirm: result }));
          return fail(result);
        }
        confirmField = "allowed";
      }
    }
    try {
      const value = await dispatch(desk, call);
      await ctx.audit?.record(writeRecord(ctx, call, sentence, { result: "ok", confirm: confirmField }));
      return ok(publicResult(call, value));
    } catch (err) {
      const message = redactError(err) || "That call failed.";
      // The client keeps getting redactError's line. The audit keeps that same line whole, scrubbed, in `error`.
      await ctx.audit?.record(writeRecord(ctx, call, sentence, { result: "error", confirm: confirmField }, { error: message }));
      return fail(message);
    }
  } finally {
    if (held) ctx.guard.leave(ctx.token.id);
  }
}

/**
 * A write record. The accepted call is always kept, with the session id, and
 * the detail fields are added only when this record has them.
 */
function writeRecord(
  ctx: McpRequestContext,
  call: McpCall,
  summary: string,
  outcome: { result: McpAuditRecord["result"]; confirm: McpAuditConfirm },
  detail: McpAuditDetail = {},
): McpAuditRecord {
  return { label: ctx.token.label, tool: call.tool, summary, result: outcome.result, confirm: outcome.confirm, session: ctx.session, args: call, ...detail };
}

async function dispatch(desk: McpReadDesk, call: McpCall): Promise<unknown> {
  switch (call.tool) {
    case "sound_timer_test":
      return must(desk.soundTimerTest, "Sound timers are still starting.")(call.id);
    case "tts_skip":
      return must(desk.ttsSkip, "Speech is still starting.")();
    case "alert_skip":
      return must(desk.alertSkip, "Alerts are still starting.")();
    case "alert_clear":
      return must(desk.alertClear, "Alerts are still starting.")();
    case "chat_send":
      return must(desk.chatSend, "The bot is not running.")(call.text, call.platforms);
    case "layout_show":
      return must(desk.layoutShow, "That layout is not saved.")(call.layoutId);
    case "redeem_test":
      return must(desk.redeemTest, "Channel points are still starting.")(call.rewardId);
    case "action_trigger":
      return must(desk.actionTrigger, "That action is not saved.")(call.ruleId);
    case "moderate_delete":
      return must(desk.moderate, "That message is no longer in the chat.")({ action: "delete", messageId: call.messageId });
    case "moderate_ban":
      return must(desk.moderate, "That message is no longer in the chat.")({ action: "ban", messageId: call.messageId });
    case "moderate_unban":
      return must(desk.moderate, "That message is no longer in the chat.")({ action: "unban", messageId: call.messageId });
    case "moderate_timeout":
      return must(desk.moderate, "That message is no longer in the chat.")({ action: "timeout", messageId: call.messageId, seconds: call.seconds });
    case "stream_update":
      return must(desk.streamUpdate, "Could not update the stream.")(call.request);
    case "redeem_delete":
      return must(desk.redeemDelete, "That redeem is not in the app.")(call.rewardId);
    case "command_delete":
      return must(desk.commandDelete, "That command is not saved.")(call.id);
    case "timer_delete":
      return must(desk.timerDelete, "That timer is not saved.")(call.id);
    default:
      throw new Error("That tool is not available.");
  }
}

function publicResult(call: McpCall, value: unknown): unknown {
  if (call.tool === "chat_send") {
    const results = Array.isArray(jsonObject(value)?.results) ? jsonObject(value)?.results as unknown[] : [];
    return {
      results: results.map((item) => {
        const row = jsonObject(item);
        return {
          platform: typeof row?.platform === "string" ? row.platform : "",
          posted: row?.posted === true,
          reason: typeof row?.reason === "string" ? row.reason : "",
        };
      }),
    };
  }
  if (call.tool === "layout_show") return { showingId: showingLayoutId(value) };
  if (call.tool === "stream_update") return { results: streamResults(value) };
  if (call.tool === "action_trigger") {
    return { note: scrubPublicText(typeof value === "string" ? value : "", 160) };
  }
  return { ok: true };
}

/** The layout a layout_show result says is showing. "" when the desk did not say. */
function showingLayoutId(value: unknown): string {
  const row = jsonObject(value);
  return typeof row?.showingId === "string" ? row.showingId : typeof row?.activeId === "string" ? row.activeId : "";
}

/** Per-platform outcome rows of a stream_update, with the message scrubbed. */
function streamResults(value: unknown): { platform: string; ok: boolean; message: string }[] {
  const results = Array.isArray(jsonObject(value)?.results) ? jsonObject(value)?.results as unknown[] : [];
  return results.map((item) => {
    const row = jsonObject(item);
    return {
      platform: typeof row?.platform === "string" ? row.platform : "",
      ok: row?.ok === true,
      message: scrubPublicText(typeof row?.message === "string" ? row.message : "", 160),
    };
  });
}

async function messageTarget(desk: McpReadDesk, call: McpCall): Promise<string> {
  if (!("messageId" in call) || !desk.messageTarget) return "";
  const found = await desk.messageTarget(call.messageId);
  const name = typeof found === "string" ? found.trim() : "";
  if (!name || name.length > 80 || name.includes("://")) return "";
  return name.startsWith("@") ? name : `@${name.replace(/^@+/, "")}`;
}

async function waitForConfirm(confirm: McpConfirmer, sentence: string, ms: number): Promise<"allow" | "deny" | "timeout"> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    return await Promise.race([
      confirm({ sentence, signal: controller.signal }).catch(() => "deny" as const),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}

function screened(token: McpTokenRecord, name: string): boolean {
  const kind = toolClass(name);
  if (kind === "refused") return true;
  if (kind === "local" || kind === "live") return true;
  return kind === "guarded" && toolGranted(token.grants, name);
}

function countedBucket(token: McpTokenRecord, method: string, name: string): "read" | "local" | "live" | "guarded" | null {
  if (method === "resources/read") return "read";
  if (method !== "tools/call") return null;
  const bucket = rateBucket(name);
  if (!bucket) return null;
  if (bucket === "guarded" && !toolGranted(token.grants, name)) return null;
  return bucket;
}

function rpcCall(body: unknown): { id: number | string | null; method: string; name: string; args: unknown } | null {
  const row = jsonObject(body);
  if (!row || typeof row.method !== "string") return null;
  const id = typeof row.id === "string" || typeof row.id === "number" ? row.id : null;
  if (row.method === "resources/read") return { id, method: row.method, name: "read", args: {} };
  if (row.method !== "tools/call") return null;
  const params = jsonObject(row.params);
  const name = typeof params?.name === "string" ? params.name : "";
  return { id, method: row.method, name, args: params?.arguments ?? {} };
}

function tokenRecord(token: { digest: string; id?: string; label?: string; grants?: McpGrants; optOut?: McpOptOut } | null): McpTokenRecord | null {
  if (!token) return null;
  return {
    id: token.id || token.digest,
    label: token.label || "Assistant",
    digest: token.digest,
    createdAt: 0,
    grants: token.grants ?? defaultMcpGrants(),
    optOut: token.optOut ?? defaultMcpOptOut(),
  };
}

function must<T>(fn: T | undefined, message: string): T {
  if (fn === undefined) throw new Error(message);
  return fn;
}

async function toolResult(pending: Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await pending);
  } catch (err) {
    return fail(redactError(err) || "That read failed.");
  }
}

function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function bearer(header: string): string {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? "";
}

function headerString(value: string | string[] | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0] ?? "";
  return "";
}

function stripTokenQuery(url: string): string {
  const query = url.indexOf("?");
  if (query < 0) return url;
  const params = new URLSearchParams(url.slice(query + 1));
  for (const key of ["token", "access_token", "secret", "authorization"]) params.delete(key);
  const rest = params.toString();
  return rest ? `${url.slice(0, query)}?${rest}` : url.slice(0, query);
}

function sendToolError(res: ServerResponse, id: number | string | null, message: string): void {
  sendJson(res, 200, {
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: message }], isError: true },
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    // The bot's API sends these on every response; the desk's APIs match it.
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    ...extra,
  });
  res.end(payload);
}

