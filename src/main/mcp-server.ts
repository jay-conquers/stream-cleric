import type { IncomingMessage, ServerResponse } from "node:http";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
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
import { MCP_BODY_MAX, MCP_INSTRUCTIONS } from "../shared/mcp";
import { redactError } from "../shared/redact";
import type { Logger } from "./logger";
import { tokenAccepted } from "./mcp-store";
import type { OverlayServer } from "./server";

const MCP_PATH = "/mcp";
const MCP_METHODS = ["GET", "POST", "DELETE"] as const;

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
}

const READERS: Record<ReadToolName, (desk: McpReadDesk) => Promise<unknown>> = {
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
  audit_recent: async (desk) => {
    await desk.audit();
    return [];
  },
};

const noArgs = fromJsonSchema<Record<string, never>>({ type: "object", properties: {} });

/**
 * Stateless loopback handler. It does not call listen.
 * A missing token and a wrong token answer 401 with the same empty JSON body.
 */
export function createMcpRouteHandler(options: {
  desk: McpReadDesk;
  tokens: () => readonly { digest: string }[];
  log: Logger;
  version: string;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const handler = createMcpHandler(() => buildServer(options.desk, options.version), {
    legacy: "stateless",
    maxRequestBodySize: MCP_BODY_MAX,
    onerror: (error) => options.log.error("mcp request failed", { message: error.message }),
  });
  const node = toNodeHandler(handler, {
    maxRequestBodySize: MCP_BODY_MAX,
    onerror: (error) => options.log.error("mcp request failed", { message: error.message }),
  });
  let refused = 0;
  return async (req, res) => {
    if (req.url) req.url = stripTokenQuery(req.url);
    const presented = bearer(headerString(req.headers.authorization));
    delete req.headers.authorization;
    if (!tokenAccepted(presented, options.tokens())) {
      refused += 1;
      options.log.warn("mcp auth refused", { refused });
      sendJson(res, 401, {});
      return;
    }
    if ((req.method ?? "GET").toUpperCase() === "DELETE") {
      sendJson(res, 200, {});
      return;
    }
    await node(req, res);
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

function buildServer(desk: McpReadDesk, version: string): McpServer {
  const server = new McpServer(
    { name: "stream-cleric", version },
    { instructions: MCP_INSTRUCTIONS },
  );
  for (const name of READ_TOOL_NAMES) {
    server.registerTool(
      name,
      { description: readToolDescription(name), inputSchema: noArgs },
      async () => toolResult(READERS[name](desk)),
    );
  }
  for (const resource of MCP_RESOURCES) {
    server.registerResource(
      resource.name,
      resource.uri,
      { mimeType: "application/json" },
      async (uri) => {
        const value = await READERS[resource.tool](desk);
        return {
          contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(value) }],
        };
      },
    );
  }
  return server;
}

async function toolResult(pending: Promise<unknown>): Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }> {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await pending) }] };
  } catch (err) {
    return { content: [{ type: "text", text: redactError(err) || "That read failed." }], isError: true };
  }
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
