/**
 * The client config a streamer copies from Settings -> Assistants.
 *
 * This module is pure on purpose: it never reads a token store, a digest, or
 * the disk. The secret is whatever the show-once reveal already put in the
 * window, or null once it is gone. A null secret becomes a visible
 * placeholder, never a re-derived or resurrected token.
 */

/** Shown to the user when the reveal has already been dismissed. It is not a token. */
export const MCP_TOKEN_PLACEHOLDER = "<paste the assistant token you generated>";

export interface McpClientConfigInput {
  /** The port the overlay server actually bound. */
  port: number;
  /** The bundled stdio shim's real path on this machine. */
  shimPath: string;
  /** The reveal-flow secret, or null when it is no longer shown. */
  secret: string | null;
}

/** The HTTP variant: the loopback MCP route and the bearer. */
export interface McpHttpClientConfig {
  url: string;
  headers: { Authorization: string };
}

/** The stdio variant: the bundled shim and the environment it reads. */
export interface McpStdioClientConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface McpClientConfig {
  http: McpHttpClientConfig;
  stdio: McpStdioClientConfig;
}

/**
 * Both variants for one copied config. The HTTP URL uses the bound port, and
 * the stdio entry passes the same port and token in the variables the shim
 * reads. When no secret is revealed, both carry the placeholder.
 */
export function mcpClientConfig(input: McpClientConfigInput): McpClientConfig {
  const token = revealed(input.secret) ?? MCP_TOKEN_PLACEHOLDER;
  const port = Number.isInteger(input.port) && input.port > 0 ? input.port : 4777;
  const shim = input.shimPath.trim() || "mcp-stdio.mjs";
  return {
    http: {
      url: `http://127.0.0.1:${port}/mcp`,
      headers: { Authorization: `Bearer ${token}` },
    },
    stdio: {
      command: "node",
      args: [shim],
      env: {
        STREAM_CLERIC_MCP_PORT: String(port),
        STREAM_CLERIC_MCP_TOKEN: token,
      },
    },
  };
}

/** The two variants as one JSON document, both entries under `mcpServers`. */
export function mcpClientConfigJson(input: McpClientConfigInput): string {
  const config = mcpClientConfig(input);
  return JSON.stringify({
    mcpServers: {
      "stream-cleric-http": config.http,
      "stream-cleric-stdio": config.stdio,
    },
  }, null, 2);
}

/** A secret only when the reveal gave us one; trimming cannot invent a token. */
function revealed(secret: string | null): string | null {
  if (typeof secret !== "string") return null;
  const trimmed = secret.trim();
  return trimmed ? trimmed : null;
}
