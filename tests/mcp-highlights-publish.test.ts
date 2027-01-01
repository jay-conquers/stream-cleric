import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { McpStore } from "../src/main/mcp-store";
import {
  createMcpRouteHandler,
  syncMcpRoute,
  type McpConfirmer,
  type McpReadDesk,
} from "../src/main/mcp-server";
import { OverlayServer } from "../src/main/server";
import type { McpOptOut } from "../src/shared/mcp";
import { defaultReview, type ReviewState } from "../src/shared/highlights-review";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

/**
 * #974: highlights_publish is the guarded sibling of highlights_export. These
 * tests hold it to the same footprint: one run id, the run named in the
 * confirm sentence, the service's own refusals surfaced verbatim, and no state
 * check of the tool layer's own that could drift from `publishRun`.
 */

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

const RUN = "run-1";
const SOURCE_PATH = "/Users/alice/Recordings/Secret Folder/stream.mp4";
const NOT_RENDERED = "Render the reel before publishing.";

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
  publishRun: ReturnType<typeof vi.fn>;
}

function fake(over: { run?: RawRun | null; review?: RawReview | null; noPublish?: boolean } = {}): Fake {
  const runs = new Map<string, RawRun>();
  const reviews = new Map<string, RawReview>();
  if (over.run !== null) runs.set(RUN, over.run ?? run());
  if (over.review !== null) reviews.set(RUN, over.review ?? review("rendered"));
  // The service's own answer: the review view after the publish. `publishRun`
  // also moves the stored review, so a later read agrees with the result.
  const publishRun = vi.fn(async () => {
    reviews.set(RUN, review("published"));
    return { review: review("published") };
  });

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
    highlightsSettings: () => ({}),
    highlightsRun: (runId) => {
      const row = runs.get(runId);
      if (!row) throw new Error("That run could not be found.");
      return row;
    },
    highlightsReview: (runId) => reviews.get(runId) ?? review("draft"),
    ...(over.noPublish ? {} : { publishHighlightRun: publishRun }),
  };

  return { desk, runs, reviews, publishRun };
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

function toolNames(body: unknown): string[] {
  const result = body as { result?: { tools?: { name: string }[] } };
  return (result.result?.tools ?? []).map((tool) => tool.name);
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

interface Started {
  port: number;
  token: string;
  audit: McpAudit;
  store: McpStore;
}

async function start(
  read: McpReadDesk,
  options: { confirm?: McpConfirmer; highlights?: boolean; optOut?: Partial<McpOptOut> } = {},
): Promise<Started> {
  const dir = tempDir("cleric-mcp-highlights-publish-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const id = store.state().tokens[0]?.id ?? "";
  if (options.highlights !== false) await store.setGrants(id, { highlights: true });
  if (options.optOut) await store.setOptOut(id, options.optOut);
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: read,
    tokens: () => store.records(),
    log,
    version: "0.48.0",
    confirm: options.confirm ?? (async () => "allow"),
    audit,
  }));
  const port = await server.start(0);
  return { port, token: created.secret, audit, store };
}

describe("highlights_publish", () => {
  it("publishes a rendered run and returns the review it published", async () => {
    const f = fake();
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, { confirm });

    const text = await call(started.port, started.token, "highlights_publish", { runId: RUN });

    const result = JSON.parse(text) as { ok: boolean; review?: { runId: string; state: string } };
    expect(result.ok).toBe(true);
    expect(result.review?.runId).toBe(RUN);
    expect(result.review?.state).toBe("published");
    expect(text).not.toContain("/Users/alice");
    expect(f.publishRun).toHaveBeenCalledWith(RUN);

    // The confirm sentence names the run the way its siblings do and says the
    // video goes public on YouTube.
    expect(confirm).toHaveBeenCalledTimes(1);
    const sentence = confirm.mock.calls[0]?.[0].sentence ?? "";
    expect(sentence).toContain("stream.mp4");
    expect(sentence).toContain("publish the highlights run");
    expect(sentence).toContain("YouTube");
    expect(sentence).toContain("publicly");
    expect(sentence).not.toContain("/Users/alice");
    expect(sentence).not.toContain("Recordings");

    // The audit keeps the call and the review row on both sides.
    const row = started.audit.recent().find((entry) => entry.tool === "highlights_publish");
    expect(row?.args).toEqual({ tool: "highlights_publish", runId: RUN });
    expect(row?.before).toEqual({ runId: RUN, state: "rendered", chosenThumbnail: null });
    expect(row?.after).toEqual({ runId: RUN, state: "published", chosenThumbnail: null });
    expect(JSON.stringify(row)).not.toContain("/Users/alice");
  });

  it("is hidden without the highlights grant and listed with it", async () => {
    const f = fake();
    const hidden = await start(f.desk, { highlights: false });
    const withoutGrant = await raw(hidden.port, hidden.token, "tools/list") as { status: number; body: unknown };
    expect(withoutGrant.status).toBe(200);
    expect(toolNames(withoutGrant.body)).not.toContain("highlights_publish");

    const shown = await start(f.desk, { highlights: true });
    const withGrant = await raw(shown.port, shown.token, "tools/list") as { status: number; body: unknown };
    expect(toolNames(withGrant.body)).toContain("highlights_publish");
  });

  it("takes the category opt-out and Act without asking as the same no-dialog path as its siblings", async () => {
    for (const optOut of [{ highlights: true }, { actWithoutAsking: true }] as Partial<McpOptOut>[]) {
      const f = fake();
      const confirm = vi.fn<McpConfirmer>(async () => "allow");
      const started = await start(f.desk, { confirm, optOut });

      const text = await call(started.port, started.token, "highlights_publish", { runId: RUN });

      expect(JSON.parse(text).ok, JSON.stringify(optOut)).toBe(true);
      expect(confirm, JSON.stringify(optOut)).not.toHaveBeenCalled();
      expect(f.publishRun, JSON.stringify(optOut)).toHaveBeenCalledWith(RUN);
    }
  });

  it("records a denied confirmation as denied and publishes nothing", async () => {
    const f = fake();
    const started = await start(f.desk, { confirm: async () => "deny" });

    const text = await call(started.port, started.token, "highlights_publish", { runId: RUN });

    expect(text).toBe("denied");
    expect(f.publishRun).not.toHaveBeenCalled();
    const row = started.audit.recent().find((entry) => entry.tool === "highlights_publish");
    expect(row?.result).toBe("denied");
  });

  it("refuses with the sibling starting message when the desk has no publish door", async () => {
    const f = fake({ noPublish: true });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, { confirm });

    const text = await call(started.port, started.token, "highlights_publish", { runId: RUN });

    expect(text).toBe("Highlights is still starting.");
  });

  it("surfaces the service's own not-rendered refusal verbatim, from the desk", async () => {
    const f = fake();
    f.publishRun.mockRejectedValueOnce(new Error(NOT_RENDERED));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, { confirm });

    const text = await call(started.port, started.token, "highlights_publish", { runId: RUN });

    expect(text).toBe(NOT_RENDERED);
    expect(f.publishRun).toHaveBeenCalledWith(RUN);
  });

  it("adds no state check of its own: a draft run still reaches the desk, which owns the refusal", async () => {
    const f = fake({ review: review("draft") });
    f.publishRun.mockRejectedValueOnce(new Error(NOT_RENDERED));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, { confirm });

    const text = await call(started.port, started.token, "highlights_publish", { runId: RUN });

    // Parity is inherited: the tool layer neither pre-checks the review state
    // nor rewrites the service's sentence.
    expect(text).toBe(NOT_RENDERED);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(f.publishRun).toHaveBeenCalledWith(RUN);
  });

  it("surfaces the service's already-publishing and not-connected refusals verbatim", async () => {
    for (const message of ["That run is already publishing.", "Connect your YouTube account before publishing."]) {
      const f = fake();
      f.publishRun.mockRejectedValueOnce(new Error(message));
      const started = await start(f.desk);
      expect(await call(started.port, started.token, "highlights_publish", { runId: RUN }), message).toBe(message);
    }
  });

  it("refuses a path-shaped run id and any extra argument", async () => {
    const f = fake();
    const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [{ runId: "/Users/alice/Recordings/evil" }, "That call is refused."],
      [{ runId: "../outside" }, "That call is refused."],
      [{ runId: "https://evil.example/a" }, "That call is refused."],
      [{ runId: RUN, title: "Anything else" }, "That call is refused."],
      [{ runId: RUN, extra: 1 }, "That call is refused."],
      [{}, "That run could not be found."],
    ];
    // A fresh token per case keeps each refusal in its own guarded bucket.
    for (const [args, message] of cases) {
      const confirm = vi.fn<McpConfirmer>(async () => "allow");
      const started = await start(f.desk, { confirm });
      expect(await call(started.port, started.token, "highlights_publish", args), JSON.stringify(args)).toBe(message);
      expect(confirm, JSON.stringify(args)).not.toHaveBeenCalled();
    }
    expect(f.publishRun).not.toHaveBeenCalled();
  });

  it("reports a thumbnail failure the upload could not roll back", async () => {
    const f = fake();
    f.publishRun.mockResolvedValueOnce({
      review: review("published"),
      thumbnailError: "The thumbnail could not be set. Open the video on YouTube to set it.",
    });
    const started = await start(f.desk);

    const text = await call(started.port, started.token, "highlights_publish", { runId: RUN });

    const result = JSON.parse(text) as { ok: boolean; review?: { state: string }; thumbnailError?: string };
    expect(result.ok).toBe(true);
    expect(result.review?.state).toBe("published");
    expect(result.thumbnailError).toContain("could not be set");
  });

  it("surfaces the service's run-not-found refusal instead of checking existence itself", async () => {
    const f = fake({ run: null, review: null });
    f.publishRun.mockRejectedValueOnce(new Error("That run could not be found."));
    const started = await start(f.desk);

    expect(await call(started.port, started.token, "highlights_publish", { runId: RUN })).toBe("That run could not be found.");
    expect(f.publishRun).toHaveBeenCalledWith(RUN);
  });
});
