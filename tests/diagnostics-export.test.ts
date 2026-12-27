import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BotStore } from "../packages/bot/src/index.ts";
import { AskHistory } from "../src/main/ask-history";
import { buildDiagnostics, findRelayLog, type DiagnosticsDeps } from "../src/main/diagnostics";
import { HighlightsJobStore, highlightsRoot, runsRoot } from "../src/main/highlights/job-store";
import { HighlightsRunIndex } from "../src/main/highlights/run-index";
import { registerDiagnosticsIpc } from "../src/main/ipc/diagnostics";
import type { WindowIpc } from "../src/main/ipc/types";
import { McpAudit } from "../src/main/mcp-audit";
import { SettingsStore } from "../src/main/settings";
import { appLogPath } from "../src/shared/logger";
import { SECRET_PATTERN } from "../src/shared/redact";
import { tempDir, writeJson } from "./helpers/tmp";

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);

/** Obviously fake values. None of these looks like a real credential. */
const FAKE = {
  botPathId: "123456789012345678",
  botPathToken: "FAKE-DISCORD-PATH-TOKEN-000000000000",
  botQueryToken: "fake-bot-query-token-0000",
  botHookSecret: "fake-bot-hook-secret-0000",
  askKey: "fake-ask-key-value-0000",
  askQueryToken: "fake-ask-query-token-0000",
  obsPassword: "fake-obs-password-0000",
  relaySecret: "fake-relay-secret-0000",
  appLogSecret: "fake-app-log-secret-0000",
  appOauthSecret: "FAKE-APP-OAUTH-0000",
  highlightsQueryToken: "fake-highlights-query-token-0000",
  settingsHistorySecret: "fake-settings-history-secret-0000",
  mcpPage: "https://example.com/chat?page=2",
};

function fixture(): string {
  const dir = tempDir("cleric-diagnostics-");
  writeJson(dir, "settings.json", {
    platforms: { confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false },
    twitchClientId: "client1234567890",
    twitchChannel: "examplechannel",
    youtubeChannelId: "UCexamplechannel00000001",
    overlayPort: 4777,
    highlights: {
      sourceFolder: "/recordings",
      whisperModel: "small",
      autoPrepare: true,
      autoPrepareOfferSeen: true,
      reelBuildOfferSeen: false,
      selectionModel: { connectionId: "", model: "" },
      titlingModel: { connectionId: "", model: "" },
    },
  });
  writeJson(dir, "settings-history.json", {
    version: 1,
    entries: [
      {
        at: 1,
        source: "ui",
        changes: [
          // A hand-edited value under a secret-shaped path: the read re-derives the shape, never the value.
          { path: "twitchClientSecret", before: FAKE.settingsHistorySecret, after: FAKE.settingsHistorySecret },
          { path: "twitchChannel", before: "oldchannel", after: "examplechannel" },
        ],
      },
    ],
  });
  writeJson(dir, "mcp-audit.json", {
    version: 1,
    entries: [
      { at: 10, label: "Cursor", tool: "tts_skip", summary: "Skipped one line.", result: "error", confirm: "none", error: "fake failure" },
      { at: 11, label: "Cursor", tool: "tts_skip", summary: "Skipped one line.", result: "ok", confirm: "none", args: { tool: "tts_skip", url: FAKE.mcpPage } },
    ],
  });
  writeJson(dir, "bot-log.json", {
    version: 1,
    entries: [
      { t: 20, action: "error", user: "", text: `failed at https://hooks.example/in?token=${FAKE.botQueryToken}`, by: "bot" },
      { t: 21, action: "hook", user: "ada", text: "Alert failed: boom", by: "twitch" },
      { t: 22, action: "timeout", user: "bob", text: "60s spam", by: "mod", before: { author: "bob", userId: "1", message: { id: "m1", text: "hi" } }, after: { timeoutSec: 60 } },
      { t: 23, action: "hook", user: "ada", text: "Alert HTTP 200 12ms", by: "twitch" },
    ],
  });
  writeJson(dir, "bot-changes.json", {
    version: 1,
    entries: [
      {
        t: 30,
        area: "hooks",
        op: "update",
        name: "Alert hook",
        via: "desk",
        before: { url: `https://discord.com/api/webhooks/${FAKE.botPathId}/${FAKE.botPathToken}`, secret: FAKE.botHookSecret },
        after: { url: `https://hooks.example/in?token=${FAKE.botQueryToken}`, secret: FAKE.botHookSecret },
      },
      { t: 31, area: "commands", op: "add", name: "!lurk", via: "desk", after: { id: "1", name: "lurk", response: "ok", enabled: true } },
    ],
  });
  writeJson(dir, "ask-keys.json", { version: 1, keys: { ask: FAKE.askKey } });
  writeJson(dir, "obs-websocket.json", { host: "127.0.0.1", port: 4455, password: FAKE.obsPassword, connect: false, allowRemote: false });
  writeJson(dir, "ask-history.json", {
    version: 1,
    entries: [
      {
        at: 40,
        question: `is https://hooks.example/in?token=${FAKE.askQueryToken} safe`,
        displayName: "ada",
        platform: "twitch",
        persona: "Jeeves",
        connectionLabel: "xAI",
        model: "grok",
        outcome: "answered",
        answer: "yes",
        durationMs: 10,
      },
      { at: 41, question: "plain question", displayName: "bob", platform: "twitch", persona: "Jeeves", connectionLabel: "xAI", model: "grok", outcome: "answered", durationMs: 5 },
    ],
  });
  fs.mkdirSync(highlightsRoot(dir), { recursive: true });
  writeJson(path.join(highlightsRoot(dir)), "highlights-index.json", {
    version: 1,
    rows: [
      { runId: "run-failed", sourceName: "stream.mp4", status: "failed", startedAt: 50, finishedAt: 51, failedStep: "transcribe", reason: `failed at https://hooks.example/in?token=${FAKE.highlightsQueryToken}` },
      { runId: "run-ok", sourceName: "stream2.mp4", status: "success", startedAt: 52, finishedAt: 53 },
      { runId: "run-gone", sourceName: "gone.mp4", status: "cancelled", startedAt: 54, finishedAt: 55 },
    ],
  });
  writeManifest(dir, {
    runId: "run-failed",
    sourcePath: "/recordings/stream.mp4",
    createdAt: 50,
    step: "transcribe",
    heartbeat: 51,
    report: { status: "failed", summary: "Transcription failed.", artifacts: {}, finishedAt: 51, failedStep: "transcribe", reason: "The model could not start." },
  });
  writeManifest(dir, {
    runId: "run-ok",
    sourcePath: "/recordings/stream2.mp4",
    createdAt: 52,
    step: "review",
    heartbeat: 53,
    report: { status: "success", summary: "Reel ready.", artifacts: { reel: "reel.mp4" }, finishedAt: 53 },
  });

  fs.mkdirSync(path.dirname(appLogPath(dir)), { recursive: true });
  fs.writeFileSync(appLogPath(dir), [
    "2026-12-23T00:00:00.000Z stream-cleric info started app",
    `2026-12-23T00:00:01.000Z stream-cleric error failed at https://hooks.example/in?token=${FAKE.appLogSecret}`,
    `2026-12-23T00:00:02.000Z stream-cleric error oauth:${FAKE.appOauthSecret}`,
    "2026-12-23T00:00:03.000Z stream-cleric info fine",
    "",
  ].join("\n"));
  fs.writeFileSync(`${appLogPath(dir)}.1`, "2026-12-23T00:00:04.000Z stream-cleric error archived failure\n");
  fs.writeFileSync(path.join(dir, "relay.log"), [
    "2026-12-23T00:00:00.000Z stream-cleric info relay started",
    `2026-12-23T00:00:01.000Z stream-cleric error rejected https://hooks.example/in?token=${FAKE.relaySecret}`,
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(dir, "relay.log.1"), "2026-12-23T00:00:02.000Z stream-cleric info older relay line\n");
  return dir;
}

function writeManifest(dir: string, input: {
  runId: string;
  sourcePath: string;
  createdAt: number;
  step: string;
  heartbeat: number;
  report: Record<string, unknown>;
}): void {
  const runDir = path.join(runsRoot(dir), input.runId);
  fs.mkdirSync(runDir, { recursive: true });
  writeJson(runDir, "job.json", {
    version: 1,
    runId: input.runId,
    sourcePath: input.sourcePath,
    sourceStartMs: 0,
    createdAt: input.createdAt,
    updatedAt: input.heartbeat,
    step: input.step,
    steps: {
      source: { status: "done" },
      transcribe: { status: "done" },
      scan: { status: "done" },
      shortlist: { status: "done" },
      render: { status: "done" },
      review: { status: "done" },
      upload: { status: "done" },
    },
    heartbeat: input.heartbeat,
    report: input.report,
  });
}

function depsFor(dir: string): DiagnosticsDeps {
  const settings = new SettingsStore(dir);
  const audit = new McpAudit(dir);
  const bot = new BotStore(dir);
  const index = new HighlightsRunIndex({ dir: highlightsRoot(dir) });
  const jobs = new HighlightsJobStore({ root: runsRoot(dir) });
  const ask = new AskHistory(dir);
  return {
    dir,
    settings,
    mcpAuditExport: () => audit.exportJson(NOW),
    mcpEnabled: () => true,
    modLog: () => bot.loadModLog(),
    changeLog: () => bot.loadChangeLog(),
    highlightsIndex: () => index.rows(),
    highlightsReport: (runId) => jobs.read(runId)?.report ?? null,
    askHistory: () => ask.recent(),
    appLogFile: appLogPath(dir),
    relayLogFile: path.join(dir, "relay.log"),
    appVersion: "0.37.5",
    platform: "darwin",
    arch: "arm64",
    now: () => NOW,
    botMode: () => "embedded",
  };
}

function bundleOf(dir: string): { bundle: Record<string, unknown>; text: string } {
  const packed = buildDiagnostics(depsFor(dir));
  const text = packed.text;
  return { bundle: JSON.parse(text) as Record<string, unknown>, text };
}

describe("diagnostics export", () => {
  it("carries every audit surface and never a seeded secret", () => {
    const dir = fixture();
    const { bundle, text } = bundleOf(dir);
    expect(Object.keys(bundle).sort()).toEqual([
      "appLog", "askHistory", "botChanges", "bundleVersion", "highlightsIndex", "highlightsReports",
      "manifest", "mcpAudit", "modLog", "relayLog", "settingsHistory",
    ]);
    expect(bundle.bundleVersion).toBe(1);
    expect((bundle.manifest as Record<string, unknown>).bundleVersion).toBe(1);

    for (const secret of [
      FAKE.botPathId, FAKE.botPathToken, FAKE.botQueryToken, FAKE.botHookSecret, FAKE.askKey,
      FAKE.askQueryToken, FAKE.obsPassword, FAKE.relaySecret, FAKE.appLogSecret, FAKE.appOauthSecret,
      FAKE.highlightsQueryToken, FAKE.settingsHistorySecret,
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    SECRET_PATTERN.lastIndex = 0;
    expect(text).not.toMatch(SECRET_PATTERN);

    // Positive controls: the bundle is not empty and kept the non-secret content.
    expect(text).toContain("examplechannel");
    expect(text).toContain("Alert failed: boom");
    expect(text).toContain("Alert hook");
    expect(text).toContain("!lurk");
    expect(text).toContain("run-failed");
    expect(text).toContain("plain question");
    expect(text).toContain("started app");
    expect(text).toContain("relay started");
    expect(text).toContain("discord.com/api/webhooks/[redacted]/[redacted]");
  });

  it("keeps the MCP audit payload byte-for-byte and exempt from the scrub, with args redacted at the source", () => {
    const dir = fixture();
    const packed = buildDiagnostics(depsFor(dir));
    const bundle = JSON.parse(packed.text) as Record<string, unknown>;
    const expected = JSON.parse(new McpAudit(dir).exportJson(NOW).text) as unknown;
    expect(bundle.mcpAudit).toEqual(expected);
    // The URL's query string was dropped by the audit's own redaction (#622); the host survives.
    expect(JSON.stringify(bundle.mcpAudit)).toContain("example.com/chat");
    expect(JSON.stringify(bundle.mcpAudit)).not.toContain("?page=2");
  });

  it("pairs index rows with the reports still on disk, and leaves a discarded run without one", () => {
    const dir = fixture();
    const { bundle } = bundleOf(dir);
    const reports = bundle.highlightsReports as { runId: string; report: { status: string } }[];
    expect(reports.map((entry) => entry.runId)).toEqual(["run-failed", "run-ok"]);
    expect(reports[0]?.report).toMatchObject({ status: "failed", summary: "Transcription failed." });
    expect(reports[1]?.report).toMatchObject({ status: "success", summary: "Reel ready." });
  });

  it("tracks the settings fixture in the manifest and counts the fixture's errors", () => {
    const dir = fixture();
    const { bundle } = bundleOf(dir);
    const manifest = bundle.manifest as Record<string, unknown>;
    const features = manifest.features as Record<string, unknown>;
    expect(features).toMatchObject({
      platforms: { twitch: true, youtube: true, kick: false, rumble: false },
      mcpEnabled: true,
      highlightsAutoPrepare: true,
      highlightsSourceFolderSet: true,
      botMode: "embedded",
    });
    const errors = manifest.recentErrors as {
      appLog: { errorCount: number; lastErrors: string[] };
      highlightsByStep: Record<string, number>;
      mcpAuditErrors: number;
      modLogErrors: number;
    };
    expect(errors.appLog.errorCount).toBe(3);
    expect(errors.appLog.lastErrors).toHaveLength(3);
    expect(errors.appLog.lastErrors.every((line) => line.includes(" error "))).toBe(true);
    expect(errors.highlightsByStep).toEqual({ transcribe: 1 });
    expect(errors.mcpAuditErrors).toBe(1);
    expect(errors.modLogErrors).toBe(2);
    expect(manifest.relay).toBe("local");
  });

  it("still exports from an empty config dir, with empty sections and no local relay", () => {
    const dir = tempDir("cleric-diagnostics-empty-");
    const deps = depsFor(dir);
    const packed = buildDiagnostics({ ...deps, relayLogFile: null });
    const bundle = JSON.parse(packed.text) as Record<string, unknown>;
    expect(packed.name).toMatch(/^stream-cleric-diagnostics-\d{4}-\d{2}-\d{2}\.json$/);
    expect(bundle).toMatchObject({
      bundleVersion: 1,
      appLog: { current: "", newestArchive: "" },
      settingsHistory: [],
      modLog: [],
      botChanges: [],
      highlightsIndex: [],
      highlightsReports: [],
      askHistory: [],
    });
    expect(bundle).not.toHaveProperty("relayLog");
    expect((bundle.manifest as Record<string, unknown>).relay).toBe("not local");
  });

  it("writes the assembled bundle in main, and writes nothing when the save is cancelled", async () => {
    const dir = tempDir("cleric-diagnostics-ipc-");
    const packed = buildDiagnostics({ ...depsFor(dir), relayLogFile: null });
    const target = path.join(dir, "exported-diagnostics.json");
    let chosen: string | null = target;
    const dialogs: unknown[] = [];
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
    registerDiagnosticsIpc({
      ipc: {
        handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, fn),
      },
      dialog: {
        showSaveDialog: async (options: unknown) => {
          dialogs.push(options);
          return chosen ? { canceled: false, filePath: chosen } : { canceled: true, filePath: undefined };
        },
      },
      shell: {},
      runtime: { diagnosticsExport: () => packed },
      requireUpdates: () => {
        throw new Error("no updates in this harness");
      },
    } as unknown as WindowIpc);
    const handler = handlers.get("app:diagnostics-export");
    if (!handler) throw new Error("handler missing");

    expect(await handler({})).toEqual({ saved: true });
    expect(dialogs).toEqual([{
      title: "Export diagnostics",
      defaultPath: expect.stringMatching(/^stream-cleric-diagnostics-\d{4}-\d{2}-\d{2}\.json$/),
      filters: [{ name: "Diagnostics", extensions: ["json"] }],
    }]);
    expect(JSON.parse(fs.readFileSync(target, "utf8"))).toMatchObject({ bundleVersion: 1 });
    chosen = null;
    expect(await handler({})).toBeNull();
  });

  it("finds the relay log at RELAY_LOG_FILE, then the config dir, then the working dir, and reports none when absent", () => {
    const dir = tempDir("cleric-diagnostics-relay-");
    const elsewhere = tempDir("cleric-diagnostics-relay-cwd-");
    const cwd = process.cwd();
    const previous = process.env.RELAY_LOG_FILE;
    try {
      // The relay package's own default is ./relay.log, so the working dir is
      // the last candidate. Stand somewhere empty so this test is not at the
      // mercy of another suite's relay file.
      process.chdir(elsewhere);
      delete process.env.RELAY_LOG_FILE;
      expect(findRelayLog(dir)).toBeNull();
      fs.writeFileSync(path.join(dir, "relay.log"), "from config dir\n");
      expect(findRelayLog(dir)).toBe(path.join(dir, "relay.log"));
      const fromEnv = path.join(dir, "from-env.log");
      fs.writeFileSync(fromEnv, "from env\n");
      process.env.RELAY_LOG_FILE = fromEnv;
      expect(findRelayLog(dir)).toBe(fromEnv);
      delete process.env.RELAY_LOG_FILE;
      fs.rmSync(path.join(dir, "relay.log"));
      fs.writeFileSync(path.join(elsewhere, "relay.log"), "from working dir\n");
      expect(findRelayLog(dir)).toBe(path.join(process.cwd(), "relay.log"));
    } finally {
      process.chdir(cwd);
      if (previous === undefined) delete process.env.RELAY_LOG_FILE;
      else process.env.RELAY_LOG_FILE = previous;
    }
  });
});
