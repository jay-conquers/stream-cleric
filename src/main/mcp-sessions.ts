/**
 * Streamable HTTP sessions for tokens with the Ask grant.
 * Eight sessions, at most two per token. A session with no activity for 30
 * minutes closes, even while its GET is open. Activity is a call through the
 * session, a question pushed to it, or the GET opening; that GET is the
 * notification stream. Tool calls with no session id stay on the stateless
 * handler.
 *
 * A session follows its token's stored state, not the state it opened under.
 * The token is asked about on every push and on every prune, and a session
 * whose token has stopped working for Ask is dropped: a question is never
 * pushed to it, its stream is closed, and it stops counting as connected.
 */

import { randomUUID } from "node:crypto";
import { jsonObject } from "../shared/record";
import type { IncomingMessage, ServerResponse } from "node:http";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { JSONRPCMessage, McpServer } from "@modelcontextprotocol/server";
import type { McpTokenRecord } from "../shared/mcp";
import type { McpAudit } from "./mcp-audit";
import { ASK_NOTIFICATION, type AskBoard, type AskQuestionCard } from "./ask-board";

export const ASK_SESSION_CAP = 8;
/** How many of those sessions one token may hold. A token at this many is refused until it lets one go. */
export const ASK_SESSION_SEATS_PER_TOKEN = 2;
export const ASK_SESSION_IDLE_MS = 30 * 60 * 1000;

export interface AskSessionSlot {
  id: string;
  tokenId: string;
  lastActivity: number;
  sseOpen: boolean;
}

export class AskSessionTable {
  private rows: AskSessionSlot[] = [];

  constructor(private readonly now: () => number) {}

  /**
   * Close the sessions that have been quiet for 30 minutes. An open GET was
   * activity when it opened and is not activity after that: a session whose
   * stream is open but that has heard nothing in that time goes too, and the
   * client can initialize again.
   */
  sweep(): string[] {
    const now = this.now();
    const closed: string[] = [];
    this.rows = this.rows.filter((row) => {
      if (now - row.lastActivity >= ASK_SESSION_IDLE_MS) {
        closed.push(row.id);
        return false;
      }
      return true;
    });
    return closed;
  }

  ids(): string[] {
    return this.rows.map((row) => row.id);
  }

  hasRoom(): boolean {
    return this.rows.length < ASK_SESSION_CAP;
  }

  /**
   * Whether this token may open one more session, and what has to happen
   * first. A token that already holds its own seats is refused, and nothing
   * of any other token's is touched. Under its own seats, a token opening
   * into a full table takes the oldest session with nothing open; when every
   * session has its GET open, the table is full.
   */
  admit(tokenId: string): { action: "ok" } | { action: "seats" } | { action: "evict"; id: string } | { action: "full" } {
    if (this.rows.filter((row) => row.tokenId === tokenId).length >= ASK_SESSION_SEATS_PER_TOKEN) return { action: "seats" };
    if (this.hasRoom()) return { action: "ok" };
    const quiet = this.rows.filter((row) => !row.sseOpen).sort((a, b) => a.lastActivity - b.lastActivity)[0];
    if (!quiet) return { action: "full" };
    return { action: "evict", id: quiet.id };
  }

  add(id: string, tokenId: string): void {
    if (this.rows.some((row) => row.id === id)) return;
    this.rows.push({ id, tokenId, lastActivity: this.now(), sseOpen: false });
  }

  remove(id: string): void {
    this.rows = this.rows.filter((row) => row.id !== id);
  }

  get(id: string): AskSessionSlot | null {
    return this.rows.find((row) => row.id === id) ?? null;
  }

  /** The GET opening or closing is something the client did, so it counts as activity too. */
  markSse(id: string, open: boolean): void {
    const row = this.get(id);
    if (!row) return;
    row.sseOpen = open;
    row.lastActivity = this.now();
  }

  touch(id: string): void {
    const row = this.get(id);
    if (!row) return;
    row.lastActivity = this.now();
  }
}

interface HeldSession {
  id: string;
  tokenId: string;
  transport: NodeStreamableHTTPServerTransport;
  server: McpServer;
}

export class AskSessions {
  private readonly table: AskSessionTable;
  private readonly held = new Map<string, HeldSession>();
  private gate: Promise<void> = Promise.resolve();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly options: {
    now?: () => number;
    board: AskBoard;
    openServer: (token: McpTokenRecord) => McpServer;
    /**
     * Whether the token that opened a session may still hold it. Asked for
     * every held session each time a question is pushed and each time the
     * sessions are pruned. The route handler answers it from the live store:
     * the record is still there, the switch is on, the token has not expired,
     * and it still has the Ask grant.
     */
    tokenLive: (tokenId: string) => boolean;
    /** The audit ring, so each question pushed over the SSE stream is recorded (#617). */
    audit?: McpAudit | null;
  }) {
    const now = options.now ?? (() => Date.now());
    this.table = new AskSessionTable(now);
    options.board.bind(
      () => this.connected(),
      (card) => this.push(card),
    );
    this.timer = setInterval(() => this.prune(), 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  connected(): boolean {
    this.prune();
    return this.table.ids().length > 0;
  }

  wants(req: IncomingMessage, parsed: unknown): boolean {
    if (sessionHeader(req)) return true;
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "GET") return true;
    return method === "POST" && isInitialize(parsed);
  }

  /** True while `id` is a session this desk opened for this token. The audit adopts a session id only then. */
  live(id: string, tokenId: string): boolean {
    this.prune();
    const row = this.table.get(id);
    return row !== null && row.tokenId === tokenId;
  }

  async handle(req: IncomingMessage, res: ServerResponse, parsed: unknown, token: McpTokenRecord): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const sid = sessionHeader(req);
    if (method === "POST" && isInitialize(parsed) && !sid) {
      await this.enqueue(() => this.open(req, res, parsed, token));
      return;
    }
    this.prune();
    const slot = sid ? this.table.get(sid) : null;
    const held = sid ? this.held.get(sid) : undefined;
    if (!slot || !held || slot.tokenId !== token.id) {
      const message = sid ? "Session not found" : "Mcp-Session-Id header is required";
      sendJson(res, sid ? 404 : 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message },
      });
      return;
    }
    // A request through the session is activity.
    this.table.touch(sid);
    if (method === "GET") {
      this.table.markSse(sid, true);
      res.on("close", () => {
        this.table.markSse(sid, false);
        this.table.touch(sid);
      });
    }
    await held.transport.handleRequest(req, res, parsed);
  }

  private prune(): void {
    for (const id of this.table.sweep()) this.drop(id);
    // A session whose token can no longer hold it goes too, however recently
    // it heard something: it is not kept for the 30 minutes a quiet one gets.
    // Each drop removes only the session being visited, which a Map walk allows.
    for (const held of this.held.values()) {
      if (!this.options.tokenLive(held.tokenId)) this.drop(held.id);
    }
  }

  private async open(req: IncomingMessage, res: ServerResponse, parsed: unknown, token: McpTokenRecord): Promise<void> {
    this.prune();
    const decision = this.table.admit(token.id);
    if (decision.action === "seats") {
      sendJson(res, 503, {
        jsonrpc: "2.0",
        id: requestId(parsed),
        error: { code: -32000, message: `Ask has ${ASK_SESSION_SEATS_PER_TOKEN} sessions open for this token.` },
      });
      return;
    }
    if (decision.action === "full") {
      sendJson(res, 503, {
        jsonrpc: "2.0",
        id: requestId(parsed),
        error: { code: -32000, message: "Ask has eight sessions open." },
      });
      return;
    }
    if (decision.action === "evict") this.drop(decision.id);
    let pending: HeldSession | null = null;
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        if (!pending) return;
        pending.id = id;
        this.table.add(id, token.id);
        this.held.set(id, pending);
      },
      onsessionclosed: (id) => {
        this.table.remove(id);
        this.held.delete(id);
      },
    });
    transport.onerror = () => undefined;
    const server = this.options.openServer(token);
    pending = { id: "", tokenId: token.id, transport, server };
    const held = pending;
    transport.onclose = () => {
      if (!held.id) return;
      this.table.remove(held.id);
      this.held.delete(held.id);
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, parsed);
    if (!held.id) await transport.close().catch(() => undefined);
  }

  private push(card: AskQuestionCard): void {
    // One record per push event, so a question delivered over the stream is
    // never invisible in the audit (#617). Fire-and-forget: the push must not
    // wait on the ring's write.
    void this.options.audit?.record({
      label: card.displayName,
      tool: "ask_question",
      summary: `Ask question from ${card.displayName} (${card.platform}): "${card.question}".`,
      result: "ok",
      confirm: "none",
      args: { tool: "ask_question", questionId: card.questionId, question: card.question },
    });
    const message = {
      jsonrpc: "2.0",
      method: ASK_NOTIFICATION,
      params: {
        questionId: card.questionId,
        displayName: card.displayName,
        platform: card.platform,
        question: card.question,
        persona: card.persona?.trim() ?? "",
      },
    } as JSONRPCMessage;
    for (const held of this.held.values()) {
      // A question never reaches a session whose token can no longer hold it.
      // The session is dropped here and now, so the stream closes and the
      // token keeps no seat by the questions it would otherwise be sent. The
      // drop removes only this session, which the walk of the map allows.
      if (!this.options.tokenLive(held.tokenId)) {
        this.drop(held.id);
        continue;
      }
      // A question reaches a session only through its open GET, so only that
      // counts as activity. The transport drops a send to a session with no
      // open stream, and a session nobody is listening to must not be kept
      // alive by pushes it never receives.
      if (this.table.get(held.id)?.sseOpen) this.table.touch(held.id);
      void held.transport.send(message).catch(() => undefined);
    }
  }

  private drop(id: string): void {
    const held = this.held.get(id);
    this.table.remove(id);
    this.held.delete(id);
    if (held) void held.transport.close().catch(() => undefined);
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.gate.then(task, task);
    this.gate = run.then(() => undefined, () => undefined);
    return run;
  }
}

function sessionHeader(req: IncomingMessage): string {
  const value = req.headers["mcp-session-id"];
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value[0]?.trim() ?? "";
  return "";
}

function isInitialize(body: unknown): boolean {
  if (Array.isArray(body)) return body.some((item) => isInitialize(item));
  const row = jsonObject(body);
  return row?.method === "initialize";
}

function requestId(body: unknown): number | string | null {
  const row = jsonObject(body);
  if (!row) return null;
  return typeof row.id === "string" || typeof row.id === "number" ? row.id : null;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}
