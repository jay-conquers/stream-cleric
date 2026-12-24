/**
 * One diagnostics bundle for support (#489).
 *
 * The app keeps its audit surfaces in several private files. Asking a person
 * to find and send each one is how a support tool fails exactly when it is
 * needed. This assembler reads every surface through the same seam its owner
 * exposes, scrubs the result again, and returns the one JSON file the save
 * dialog writes. It never writes or deletes in the config folder, and it never
 * opens a socket.
 *
 * Redaction runs twice, on purpose: the stores redact at write time, and this
 * reads files a user could have edited, so the assembled copy is copied through
 * redactDeep and every string through redactText. The MCP audit payload is the
 * one exemption from that second pass. Its store redacts at the source — args,
 * errors, and state now all pass redactText on the way in (#622) — so the
 * section carries no secret by construction, and an audit that changed on the
 * way to support is not an audit. The exemption also cannot simply be removed:
 * `redactDeep` treats a `session` key as secret-shaped and would blank the
 * audit's session correlation ids, which are not secrets.
 *
 * Every section is read inside `safe`, so a missing, rotated, or damaged store
 * leaves that section empty and never fails the export.
 */

import fs from "node:fs";
import path from "node:path";
import type { BotChangeEntry, ModLogEntry } from "../../packages/bot/src/index.ts";
import type { AskHistoryEntry } from "../shared/ask-ai";
import type { HighlightsRunIndexRow, RunReport } from "../shared/highlights";
import { appLogPath, logArchivePath } from "../shared/logger";
import { isPlatformEnabled } from "../shared/platform/selection";
import { redactDeep, redactText } from "../shared/redact";
import type { Settings } from "../shared/types";
import type { SettingsStore } from "./settings";

export const DIAGNOSTICS_BUNDLE_VERSION = 1;

export interface DiagnosticsDeps {
  /** The config directory every store lives in. */
  dir: string;
  settings: SettingsStore;
  /** The #470 export payload, exactly as its store returns it. */
  mcpAuditExport: () => { name: string; text: string };
  mcpEnabled: () => boolean;
  modLog: () => ModLogEntry[];
  changeLog: () => BotChangeEntry[];
  highlightsIndex: () => HighlightsRunIndexRow[];
  highlightsReport: (runId: string) => RunReport | null;
  askHistory: () => AskHistoryEntry[];
  /** The app log's current file. Defaults to the Logger's own path. */
  appLogFile?: string;
  /** The relay log's current file, or null when the relay is not local. Omit to look for it. */
  relayLogFile?: string | null;
  appVersion: string;
  platform: string;
  arch: string;
  now?: () => number;
  botMode: () => "embedded" | "server";
}

export interface DiagnosticsBundle {
  name: string;
  text: string;
}

/** Build the file the save dialog will write. Nothing here throws outward. */
export function buildDiagnostics(deps: DiagnosticsDeps): DiagnosticsBundle {
  const now = safe(() => (deps.now ?? Date.now)(), Date.now());
  const settings = safe(() => deps.settings.load(), null as Settings | null);
  const appLogFile = deps.appLogFile ?? appLogPath(deps.dir);
  const appLog = {
    current: readText(appLogFile),
    newestArchive: readText(logArchivePath(appLogFile)),
  };
  const relayFile = deps.relayLogFile !== undefined ? deps.relayLogFile : findRelayLog(deps.dir);
  const relayLog = relayFile
    ? { current: readText(relayFile), newestArchive: readText(logArchivePath(relayFile)) }
    : null;
  const mcpAudit = readMcpAudit(deps.mcpAuditExport, now);
  const index = safe(() => deps.highlightsIndex(), [] as HighlightsRunIndexRow[]);
  const modLog = safe(() => deps.modLog(), [] as ModLogEntry[]);
  const appErrorLines = [...errorLines(appLog.current), ...errorLines(appLog.newestArchive)];

  const base = {
    bundleVersion: DIAGNOSTICS_BUNDLE_VERSION,
    manifest: {
      bundleVersion: DIAGNOSTICS_BUNDLE_VERSION,
      exportedAt: new Date(now).toISOString(),
      appVersion: deps.appVersion,
      platform: deps.platform,
      arch: deps.arch,
      config: settings ?? {},
      features: featureFlags(settings, safe(() => deps.mcpEnabled(), false), safe(() => deps.botMode(), "embedded")),
      recentErrors: {
        appLog: {
          errorCount: appErrorLines.length,
          lastErrors: appErrorLines.slice(-10),
        },
        highlightsByStep: failuresByStep(index),
        mcpAuditErrors: auditErrors(mcpAudit),
        modLogErrors: modLog.filter(isModLogError).length,
      },
      relay: relayFile ? "local" : "not local",
    },
    appLog,
    settingsHistory: safe(() => deps.settings.history.recent(), []),
    modLog,
    botChanges: safe(() => deps.changeLog(), [] as BotChangeEntry[]),
    highlightsIndex: index,
    highlightsReports: reportsFor(index, deps),
    askHistory: safe(() => deps.askHistory(), [] as AskHistoryEntry[]),
    ...(relayLog ? { relayLog } : {}),
  };

  // Text scrub first, so a URL still has its scheme and a path token can be
  // seen; then redactDeep for secret-shaped keys and the URL rule it owns.
  const scrubbed = redactDeep(scrubTextDeep(base)) as Record<string, unknown>;
  // The audit arrives after both passes. This is the deliberate exemption.
  const bundle = { ...scrubbed, mcpAudit };

  const day = new Date(now).toISOString().slice(0, 10);
  return {
    name: `stream-cleric-diagnostics-${day}.json`,
    text: `${JSON.stringify(bundle, null, 2)}\n`,
  };
}

/**
 * The relay log is local when one of these exists, in this order: the
 * RELAY_LOG_FILE variable, `<configDir>/relay.log`, then `./relay.log` beside
 * the app's working directory. The relay package itself uses the first two of
 * those names; the third is where a relay started by hand writes.
 */
export function findRelayLog(configDir: string): string | null {
  const candidates = [
    process.env.RELAY_LOG_FILE?.trim(),
    path.join(configDir, "relay.log"),
    path.join(process.cwd(), "relay.log"),
  ];
  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return candidate;
  }
  return null;
}

/**
 * What the settings and the neighbouring stores say the app is set up to do.
 * Named after the keys that own the state: `platforms` is settings.platforms,
 * `mcpEnabled` is mcp.json's enabled flag, `highlightsAutoPrepare` and
 * `highlightsSourceFolderSet` are settings.highlights, and `botMode` is
 * bot-link.json's mode.
 */
function featureFlags(settings: Settings | null, mcpEnabled: boolean, botMode: "embedded" | "server") {
  const platforms = settings?.platforms;
  return {
    platforms: {
      twitch: isPlatformEnabled(platforms, "twitch"),
      youtube: isPlatformEnabled(platforms, "youtube"),
      kick: isPlatformEnabled(platforms, "kick"),
      rumble: isPlatformEnabled(platforms, "rumble"),
    },
    mcpEnabled: mcpEnabled === true,
    highlightsAutoPrepare: settings?.highlights?.autoPrepare === true,
    highlightsSourceFolderSet: Boolean(settings?.highlights?.sourceFolder?.trim()),
    botMode,
  };
}

/** The index's failure rows, grouped by the step that failed. A row without one is not counted here. */
function failuresByStep(rows: readonly HighlightsRunIndexRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    if (typeof row.failedStep !== "string" || !row.failedStep) continue;
    out[row.failedStep] = (out[row.failedStep] ?? 0) + 1;
  }
  return out;
}

/**
 * One entry per run whose folder still holds its report. A run the index
 * remembers but whose folder was discarded has no entry: that absence is the
 * index's point (#485).
 */
function reportsFor(rows: readonly HighlightsRunIndexRow[], deps: DiagnosticsDeps): { runId: string; report: RunReport }[] {
  return rows.flatMap((row) => {
    const report = safe(() => deps.highlightsReport(row.runId), null);
    return report ? [{ runId: row.runId, report }] : [];
  });
}

/**
 * The mod log has no error field, so this defines one from what an entry does
 * carry. An entry records a failed outcome when its action is `error` (a
 * failure the bot caught), `unsupported` (the platform refused the moderation
 * action), or `hook` with a `failed:` detail or a 4xx/5xx HTTP status. A
 * command, timer, permit, moderation, or successful hook is not an error.
 */
function isModLogError(entry: ModLogEntry): boolean {
  if (entry.action === "error" || entry.action === "unsupported") return true;
  if (entry.action !== "hook") return false;
  return /\bfailed\b/i.test(entry.text) || /\bHTTP [45]\d\d\b/.test(entry.text);
}

/** Error-level lines in the Logger's own format: `<ISO> <slug> <level> <message>`. */
function errorLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.split(" ")[2] === "error");
}

/** The parsed #470 payload. A broken export is an empty audit, never an export failure. */
function readMcpAudit(read: () => { name: string; text: string }, now: number): Record<string, unknown> {
  const fallback = { version: 1, exportedAt: new Date(now).toISOString(), entries: [] };
  try {
    const parsed: unknown = JSON.parse(read().text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : fallback;
  } catch {
    return fallback;
  }
}

/** How many entries in the audit payload ended in an error. */
function auditErrors(payload: Record<string, unknown>): number {
  const entries = payload.entries;
  if (!Array.isArray(entries)) return 0;
  return entries.filter((entry) => entry && typeof entry === "object" && (entry as Record<string, unknown>).result === "error").length;
}

/** Every string in the plain copy through the text scrub, recursing through arrays and objects. */
function scrubTextDeep(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(scrubTextDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (key === "__proto__") continue;
      out[key] = scrubTextDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function safe<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}
