import { useState, type ReactNode } from "react";
import { platformLabel } from "../../shared/platform/selection";
import type { BotChangeArea, BotChangeOp, BotChangeRow, BotChangeVia } from "../../shared/bot-snapshot";
import type { ModLogEntry } from "../../shared/bot-model";
import type { ModAction } from "../../shared/types";
import { SYNTHETIC_TAG_PREFIX } from "../../shared/bot-invoke";
import { SubNav } from "./SubNav";

/**
 * One searchable, time-ordered view over the three things the bot's history
 * is spread across: what the bot did (the action log), what the platform's
 * moderators did (the mod log), and what changed in its config (the change
 * audit). "Why did the bot do that" is answerable here, in one list.
 *
 * Private to this window, like ModLogPanel: parents must not pass these rows
 * to an overlay. The bot never sends the change record's before/after here;
 * `BotChangeRow` is only the five fields this view renders.
 *
 * The source filter and the search are component state on purpose: the view
 * is a lens over what is already loaded, not a saved page setting.
 */

type LogSource = "all" | "bot" | "platform" | "config";

const SOURCES: readonly { id: LogSource; label: string }[] = [
  { id: "all", label: "All" },
  { id: "bot", label: "Bot" },
  { id: "platform", label: "Platform" },
  { id: "config", label: "Config" },
];

const SOURCE_TAG: Record<Exclude<LogSource, "all">, string> = {
  bot: "Bot",
  platform: "Platform",
  config: "Config",
};

/** Areas in a person's words. These mirror the bot package's change areas. */
const AREA_LABEL: Record<BotChangeArea, string> = {
  commands: "Command",
  timers: "Timer",
  filters: "Spam protection",
  hooks: "Hook",
  accounts: "Account",
  platforms: "Platform",
  import: "Import",
  extras: "Extras",
  regulars: "Regulars",
};

const OP_VERB: Record<BotChangeOp, string> = {
  add: "added",
  update: "updated",
  delete: "deleted",
  replace: "replaced",
};

const VIA_LABEL: Record<BotChangeVia, string> = {
  desk: "via the app",
  api: "via the API",
  portal: "via the mod portal",
  import: "via an import",
};

/**
 * A config change as one plain line: "Command updated: !so · via the app".
 * A command's stored name carries no "!", so add the one people type.
 */
export function changeLine(row: BotChangeRow): string {
  const name = row.area === "commands" && !row.name.startsWith("!") ? `!${row.name}` : row.name;
  return `${AREA_LABEL[row.area]} ${OP_VERB[row.op]}: ${name} · ${VIA_LABEL[row.via]}`;
}

interface StreamRow {
  key: string;
  t: number;
  source: Exclude<LogSource, "all">;
  /** The row's rendered words, lowercased, for the search box. */
  search: string;
  detail: ReactNode;
}

/** The same time format ModLogPanel uses, so the two views read as one clock. */
function timeText(t: number): string {
  return new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function BotLogView({
  botLog,
  changes = [],
  actions,
  modLogEnabled,
  enabledIds,
  twitchMissingReadScopes,
  youtubeConnected,
}: {
  botLog: ModLogEntry[];
  changes?: BotChangeRow[];
  actions: ModAction[];
  modLogEnabled: boolean;
  enabledIds?: readonly string[];
  twitchMissingReadScopes: boolean;
  youtubeConnected: boolean;
}) {
  const [source, setSource] = useState<LogSource>("all");
  const [query, setQuery] = useState("");
  const showPlatform = source === "all" || source === "platform";

  // The mod log is filtered by the platforms this desk shows, exactly as
  // ModLogPanel filters it, and left out entirely when the user turned the
  // mod log off: an off switch means no platform rows, not empty ones.
  const platformRows = modLogEnabled
    ? (enabledIds ? actions.filter((action) => enabledIds.includes(action.platform)) : actions)
    : [];
  const showTwitchNote = modLogEnabled && twitchMissingReadScopes && (!enabledIds || enabledIds.includes("twitch"));
  const showYoutubeNote = modLogEnabled && youtubeConnected && (!enabledIds || enabledIds.includes("youtube"));

  const rows: StreamRow[] = [];
  for (const [index, entry] of botLog.entries()) {
    const via = entry.by.startsWith(SYNTHETIC_TAG_PREFIX)
      ? ` via assistant ${entry.by.slice(SYNTHETIC_TAG_PREFIX.length) || "unknown"}`
      : "";
    rows.push({
      key: `bot-${entry.t}-${index}`,
      t: entry.t,
      source: "bot",
      search: `${entry.action} ${entry.user} ${entry.text}${via}`.toLowerCase(),
      detail: (
        <>
          <strong>{entry.action}</strong> <em>{entry.user}</em>
          {via ? <span>{via}</span> : null}
          <p>{entry.text}</p>
        </>
      ),
    });
  }
  for (const [index, action] of platformRows.entries()) {
    const platform = platformLabel(action.platform);
    rows.push({
      key: `platform-${action.id}-${index}`,
      t: action.timestamp,
      source: "platform",
      search: `${platform} ${action.summary}`.toLowerCase(),
      detail: (
        <>
          <span className="mod-platform">{platform}</span>
          <p>{action.summary}</p>
        </>
      ),
    });
  }
  for (const [index, row] of changes.entries()) {
    const line = changeLine(row);
    rows.push({
      key: `config-${row.t}-${index}`,
      t: row.t,
      source: "config",
      search: line.toLowerCase(),
      detail: <p>{line}</p>,
    });
  }

  const needle = query.trim().toLowerCase();
  const shown = rows
    .filter((row) => source === "all" || row.source === source)
    .filter((row) => !needle || row.search.includes(needle))
    .sort((a, b) => b.t - a.t);

  return (
    <aside className="bot-card bot-log" data-testid="bot-log" aria-label="Private activity log">
      <header>
        <h3 title="What the bot did, what the platform moderated, and what changed. Newest first.">Activity</h3>
        <span className="private-tag">Private</span>
      </header>
      <SubNav
        label="Activity sources"
        className="bot-sub"
        testId="bot-log-filters"
        items={SOURCES}
        value={source}
        itemTestId={(id) => `bot-log-filter-${id}`}
        onChange={setSource}
      />
      <input
        type="search"
        data-testid="bot-log-search"
        placeholder="Search activity"
        aria-label="Search activity"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {shown.length === 0 ? (
        <p className="count" data-testid="bot-log-empty">Nothing here yet.</p>
      ) : (
        <ol>
          {shown.map((row) => (
            <li key={row.key} className={`mod-entry action-${row.source}`} data-testid={`bot-log-row-${row.source}`}>
              <time dateTime={new Date(row.t).toISOString()}>{timeText(row.t)}</time>
              <span className="bot-log-source">{SOURCE_TAG[row.source]}</span>
              {row.detail}
            </li>
          ))}
        </ol>
      )}
      {showPlatform && !modLogEnabled ? <p className="count">Mod log is off.</p> : null}
      {showPlatform && showTwitchNote ? <p className="count">Log in again to record Twitch timeouts and bans.</p> : null}
      {showPlatform && showYoutubeNote ? <p className="count mod-caveat">YouTube shows deletes and bans from this live chat.</p> : null}
    </aside>
  );
}
