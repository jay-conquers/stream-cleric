import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { McpService } from "../src/main/mcp-service";
import {
  createMcpRouteHandler,
  syncMcpRoute,
  type McpConfirmer,
  type McpReadDesk,
} from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { defaultHighlights } from "../src/shared/highlights";
import { defaultReview, type ReviewState } from "../src/shared/highlights-review";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

const RUN = "run-1";
const SOURCE_PATH = "/Users/alice/Recordings/Secret Folder/stream.mp4";
const DESTINATION = "/Users/alice/Exports";
const BUNDLE = "2026-12-22-my-stream";

interface RawRun {
  runId: string;
  sourcePath: string;
  sourceName: string;
  sourceKind: "file" | "twitch-vod";
  createdAt: number;
  step: string;
  status: string;
  heartbeat: number;
}

interface RawReview {
  runId: string;
  state: ReviewState;
  reelTitleLine: string;
  vodTitleLine: string;
  previews: string[];
  outputs: { reel: string } | null;
  chosenThumbnail: "option-a" | "option-b" | null;
  thumbnails: { "option-a": string | null; "option-b": string | null };
}

function review(state: ReviewState): RawReview {
  return {
    ...defaultReview(1),
    runId: RUN,
    state,
    previews: [],
    outputs: null,
    chosenThumbnail: null,
    thumbnails: { "option-a": null, "option-b": null },
  };
}

function run(status = "success"): RawRun {
  return { runId: RUN, sourcePath: SOURCE_PATH, sourceName: "stream.mp4", sourceKind: "file", createdAt: 10, step: "review", status, heartbeat: 20 };
}

interface Fake {
  desk: McpReadDesk;
  runs: Map<string, RawRun>;
  reviews: Map<string, RawReview>;
  exportRun: ReturnType<typeof vi.fn>;
}

function fake(over: { run?: RawRun | null; review?: RawReview | null; exportFolder?: string } = {}): Fake {
  const runs = new Map<string, RawRun>();
  const reviews = new Map<string, RawReview>();
  if (over.run !== null) runs.set(RUN, over.run ?? run());
  if (over.review !== null) reviews.set(RUN, over.review ?? review("rendered"));
  const exportRun = vi.fn(async () => ({ bundleName: BUNDLE, folder: `${DESTINATION}/${BUNDLE}` }));

  const desk: McpReadDesk = {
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
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
    messageTarget: async () => "",
    highlightsSettings: () => ({ ...defaultHighlights(), exportFolder: over.exportFolder ?? DESTINATION }),
    highlightsRun: (runId) => {
      const row = runs.get(runId);
      if (!row) throw new Error("That run could not be found.");
      return row;
    },
    highlightsReview: (runId) => reviews.get(runId) ?? review("draft"),
    exportHighlightRun: exportRun,
  };

  return { desk, runs, reviews, exportRun };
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
  const result = body as { result?: { content?: { text?: string }[] } };
  return result.result?.content?.[0]?.text ?? JSON.stringify(body);
}

async function raw(port: number, token: string, method: string, params: unknown = {}): Promise<unknown> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method: "POST", path: "/mcp", headers: mcpHeaders(token) }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: parseMcpBody(Buffer.concat(chunks).toString("utf8")) }));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function call(port: number, token: string, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const response = await raw(port, token, "tools/call", { name, arguments: args }) as { status: number; body: unknown };
  expect(response.status).toBe(200);
  return toolText(response.body);
}

async function start(read: McpReadDesk, confirm: McpConfirmer = async () => "allow"): Promise<{ port: number; token: string; audit: McpAudit }> {
  const dir = tempDir("cleric-mcp-highlights-export-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const id = store.state().tokens[0]?.id ?? "";
  await store.setGrants(id, { highlights: true });
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: read,
    tokens: () => store.records(),
    log,
    version: "0.38.0",
    confirm,
    audit,
  }));
  const port = await server.start(0);
  return { port, token: created.secret, audit };
}

describe("highlights_export", () => {
  it("exports a rendered run and reports only the bundle basename", async () => {
    const f = fake();
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);

    const text = await call(started.port, started.token, "highlights_export", { runId: RUN });

    expect(text).toContain("\"ok\":true");
    expect(JSON.parse(text)).toEqual({ ok: true, bundleName: BUNDLE });
    expect(text).not.toContain("/Users/alice");
    expect(text).not.toContain("Exports");
    expect(f.exportRun).toHaveBeenCalledWith(RUN);

    const sentence = confirm.mock.calls[0]?.[0].sentence ?? "";
    expect(sentence).toContain("stream.mp4");
    expect(sentence).toContain("export the bundle");
    expect(sentence).not.toContain("/Users/alice");
    expect(sentence).not.toContain("Exports");
    expect(sentence).not.toContain("publish");

    const row = started.audit.recent().find((entry) => entry.tool === "highlights_export");
    expect(row?.args).toEqual({ tool: "highlights_export", runId: RUN });
    expect(row?.before).toEqual({ runId: RUN, state: "rendered", chosenThumbnail: null, bundleName: null });
    expect(row?.after).toEqual({ runId: RUN, state: "rendered", chosenThumbnail: null, bundleName: BUNDLE });
    expect(JSON.stringify(row)).not.toContain("/Users/alice");
    expect(JSON.stringify(row)).not.toContain("Exports");
  });

  it("refuses before the review is rendered, before any dialog", async () => {
    for (const state of ["draft", "in-review", "approved"] as const) {
      const f = fake({ review: review(state) });
      const confirm = vi.fn<McpConfirmer>(async () => "allow");
      const started = await start(f.desk, confirm);
      const text = await call(started.port, started.token, "highlights_export", { runId: RUN });
      expect(text, state).toBe("Render the reel before exporting it.");
      expect(confirm, state).not.toHaveBeenCalled();
      expect(f.exportRun, state).not.toHaveBeenCalled();
    }
  });

  it("allows a published run through to export (#794)", async () => {
    const f = fake({ review: review("published") });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);

    const text = await call(started.port, started.token, "highlights_export", { runId: RUN });

    expect(text).toContain("\"ok\":true");
    expect(confirm).toHaveBeenCalled();
    expect(f.exportRun).toHaveBeenCalledWith(RUN);
  });

  it("re-checks at dispatch and refuses when the run leaves rendered during the dialog", async () => {
    const f = fake();
    const confirm = vi.fn<McpConfirmer>(async () => {
      f.reviews.set(RUN, review("approved"));
      return "allow";
    });
    const started = await start(f.desk, confirm);

    const text = await call(started.port, started.token, "highlights_export", { runId: RUN });

    expect(text).toBe("Render the reel before exporting it.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(f.exportRun).not.toHaveBeenCalled();
  });

  it("refuses when no export folder is saved, naming the setting", async () => {
    const f = fake({ exportFolder: "" });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);

    const text = await call(started.port, started.token, "highlights_export", { runId: RUN });

    expect(text).toBe("Choose an export folder in the Highlights settings before exporting.");
    expect(confirm).not.toHaveBeenCalled();
    expect(f.exportRun).not.toHaveBeenCalled();
  });

  it("surfaces the service's own refusal when the destination is gone at dispatch", async () => {
    const f = fake();
    f.exportRun.mockRejectedValueOnce(new Error("The export folder is not there any more. Choose it again in the Highlights settings."));
    const started = await start(f.desk);

    const text = await call(started.port, started.token, "highlights_export", { runId: RUN });

    expect(text).toMatch(/export folder is not there/i);
    expect(text).not.toContain("/Users/alice");
    expect(f.exportRun).toHaveBeenCalledWith(RUN);
  });

  it("refuses a path-shaped run id and any extra argument", async () => {
    const f = fake();
    const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [{ runId: "/Users/alice/Exports/evil" }, "That call is refused."],
      [{ runId: "../outside" }, "That call is refused."],
      [{ runId: "https://evil.example/a" }, "That call is refused."],
      [{ runId: RUN, exportFolder: "/tmp/elsewhere" }, "That call is refused."],
      [{ runId: RUN, extra: 1 }, "That call is refused."],
      [{}, "That run could not be found."],
    ];
    // A fresh token per case keeps each refusal in its own guarded bucket.
    for (const [args, message] of cases) {
      const confirm = vi.fn<McpConfirmer>(async () => "allow");
      const started = await start(f.desk, confirm);
      expect(await call(started.port, started.token, "highlights_export", args), JSON.stringify(args)).toBe(message);
      expect(confirm, JSON.stringify(args)).not.toHaveBeenCalled();
    }
    expect(f.exportRun).not.toHaveBeenCalled();
  });

  it("never reports a path-shaped bundle name in the result or the audit", async () => {
    const f = fake();
    f.exportRun.mockResolvedValueOnce({ bundleName: "/Users/alice/Exports/evil", folder: "/Users/alice/Exports/evil" });
    const started = await start(f.desk);

    const text = await call(started.port, started.token, "highlights_export", { runId: RUN });

    expect(text).toEqual(JSON.stringify({ ok: true }));
    expect(text).not.toContain("/Users/alice");
    expect(text).not.toContain("Exports");
    const row = started.audit.recent().find((entry) => entry.tool === "highlights_export");
    expect(row?.after).toMatchObject({ runId: RUN, state: "rendered", bundleName: null });
    expect(JSON.stringify(row)).not.toContain("/Users/alice");
    expect(JSON.stringify(row)).not.toContain("Exports");
  });

  it("forwards the export call through McpService's bound desk", async () => {
    const f = fake();
    const dir = tempDir("cleric-mcp-highlights-export-service-");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    servers.push(server);
    const service = new McpService({ dir, log, server, version: "0.38.0", desk: () => f.desk, confirm: async () => "allow" });
    await service.setEnabled(true);
    const created = await service.generate("Cursor");
    const id = service.state().tokens[0]?.id ?? "";
    await service.setGrants(id, { highlights: true });
    const port = await server.start(0);

    const text = await call(port, created.secret, "highlights_export", { runId: RUN });

    expect(text).toContain("\"ok\":true");
    expect(f.exportRun).toHaveBeenCalledWith(RUN);
  });
});
