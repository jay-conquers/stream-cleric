import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MCP_TOKEN_PLACEHOLDER,
  mcpClientConfig,
  mcpClientConfigJson,
} from "../src/shared/mcp-client-config";
import { mcpShimScript } from "../src/main/mcp-shim";
import { tempDir } from "./helpers/tmp";

const port = 4321;
const shimPath = "/opt/Stream Cleric/resources/mcp-stdio.mjs";
const secret = "revealed-token-not-a-real-secret";

describe("assistant client config", () => {
  it("assembles the HTTP and stdio variants from the bound port, the shim path, and the revealed token", () => {
    const config = mcpClientConfig({ port, shimPath, secret });
    expect(config.http).toEqual({
      url: "http://127.0.0.1:4321/mcp",
      headers: { Authorization: `Bearer ${secret}` },
    });
    expect(config.stdio).toEqual({
      command: "node",
      args: [shimPath],
      env: {
        STREAM_CLERIC_MCP_PORT: "4321",
        STREAM_CLERIC_MCP_TOKEN: secret,
      },
    });

    // The copied JSON is one document with both entries, and it carries the
    // revealed token only in the two places the client needs it.
    const text = mcpClientConfigJson({ port, shimPath, secret });
    const parsed = JSON.parse(text) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(parsed.mcpServers)).toEqual(["stream-cleric-http", "stream-cleric-stdio"]);
    expect(parsed.mcpServers["stream-cleric-http"]).toEqual(config.http);
    expect(parsed.mcpServers["stream-cleric-stdio"]).toEqual(config.stdio);
    expect(text.split(secret)).toHaveLength(3);
  });

  it("uses the visible placeholder when the reveal is gone, and never invents a token", () => {
    for (const gone of [null, "", "   "]) {
      const config = mcpClientConfig({ port, shimPath, secret: gone });
      expect(config.http.headers.Authorization).toBe(`Bearer ${MCP_TOKEN_PLACEHOLDER}`);
      expect(config.stdio.env.STREAM_CLERIC_MCP_TOKEN).toBe(MCP_TOKEN_PLACEHOLDER);
      const text = mcpClientConfigJson({ port, shimPath, secret: gone });
      expect(text).toContain(MCP_TOKEN_PLACEHOLDER);
      expect(text).not.toContain(secret);
    }
    expect(MCP_TOKEN_PLACEHOLDER.startsWith("<")).toBe(true);
    expect(MCP_TOKEN_PLACEHOLDER.endsWith(">")).toBe(true);
  });

  it("falls back to the default overlay port and leaves a blank shim path visible", () => {
    const config = mcpClientConfig({ port: 0, shimPath: "  ", secret });
    expect(config.http.url).toBe("http://127.0.0.1:4777/mcp");
    expect(config.stdio.args).toEqual(["mcp-stdio.mjs"]);
  });

  it("is a pure assembly seam: it cannot read a token store or a digest", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/shared/mcp-client-config.ts"), "utf8");
    // No imports at all: the assembly cannot reach a store, the disk, or Electron.
    expect(source).not.toMatch(/^import /m);
    expect(source).not.toMatch(/mcp-store|McpStore|readFileSync|readFile\(|digest\(/);
    expect(source).toContain("export function mcpClientConfig(input: McpClientConfigInput)");
    expect(source).toContain("secret: string | null");

    // The main-process seam returns only the two non-secret values. Its body
    // names no digest, no secret, and no token-store read.
    const runtime = fs.readFileSync(path.join(process.cwd(), "src/main/runtime.ts"), "utf8");
    const start = runtime.indexOf("mcpClientInfo():");
    const block = runtime.slice(start, runtime.indexOf("\n  }", start));
    expect(start).toBeGreaterThan(0);
    expect(block).toContain("shimPath");
    expect(block).toContain("this.server.port");
    expect(block).not.toMatch(/digest|secret|store\.records|\.tokens/);
  });

  it("ships the stdio shim in the packaged resources and resolves its real path", () => {
    const builder = fs.readFileSync(path.join(process.cwd(), "electron-builder.yml"), "utf8");
    expect(builder).toContain("from: scripts/mcp-stdio.mjs");
    expect(builder).toContain("to: mcp-stdio.mjs");

    // In this checkout the helper points at the repo's script, which exists.
    const dev = mcpShimScript();
    expect(path.basename(dev)).toBe("mcp-stdio.mjs");
    expect(fs.existsSync(dev)).toBe(true);

    // When packaged, the copy lives at the app's resources path.
    const resources = tempDir("cleric-mcp-resources-");
    const packaged = path.join(resources, "mcp-stdio.mjs");
    fs.writeFileSync(packaged, "// fixture\n");
    const original = Object.getOwnPropertyDescriptor(process, "resourcesPath");
    Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
    try {
      expect(mcpShimScript()).toBe(packaged);
    } finally {
      if (original) Object.defineProperty(process, "resourcesPath", original);
      else delete (process as { resourcesPath?: string }).resourcesPath;
    }
  });
});
