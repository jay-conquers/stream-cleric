import { api } from "../api";
import { useEffect, useRef, useState } from "react";
import { brand } from "../../shared/brand";
import type { BotSnapshot } from "../../shared/api";
import { defaultShoutout, defaultThanks, type ShoutoutSettings } from "../../shared/bot-model";
import type { EventsPane } from "../../shared/desk-tabs";
import { visiblePlatforms } from "../../shared/platform/selection";
import { checksFromTarget, targetFromChecks } from "../../shared/platform/target";
import { BotHooks } from "./bot-hooks";
import { BotLibrary } from "./bot-library";
import type { OverlayFocus } from "./OverlayJump";
import { SubNav } from "./SubNav";
import { PlatformChecks, botConnectionTone, commandAudienceLabel, platformLabel } from "./bot-editors";

/** The snapshot shown until the bot's first answer arrives. The Safety rail's filters editor starts from the same one. */
export const IDLE_BOT: BotSnapshot = {
  connected: false,
  status: "Starting the bot…",
  botLogin: null,
  channelLogin: "",
  broadcasterId: "",
  portalUrl: "",
  redirectUri: "",
  login: null,
  commands: [],
  timers: [],
  filters: {
    blacklist: [],
    whitelist: [],
    links: { enabled: false, action: "delete", timeoutSec: 30 },
    caps: { enabled: false, minLength: 20, maxPercent: 80, action: "delete", timeoutSec: 30 },
    symbols: { enabled: false, minLength: 20, maxPercent: 70, action: "delete", timeoutSec: 30 },
    permitSec: 60,
    platforms: "twitch",
  },
  log: [],
  seJwtSet: false,
  platforms: [],
  youtubeLogin: null,
  youtubeRedirectUri: "http://127.0.0.1:4799/youtube/callback",
  googleClientId: "",
  googleClientSecretSet: false,
  googleClientFromEnv: false,
  youtubeApiPoll: false,
  portalModeratorWrites: false,
  quotes: [],
  hooks: [],
  thanks: defaultThanks(),
  shoutout: defaultShoutout(),
};

type BotTab = "commands" | "shoutouts" | "timers" | "moderation" | "import-export";

const BOT_TABS: readonly { id: BotTab; label: string }[] = [
  { id: "commands", label: "Commands" },
  { id: "shoutouts", label: "Shoutouts" },
  { id: "timers", label: "Timers" },
  { id: "moderation", label: "Moderation" },
  { id: "import-export", label: "Import / Export" },
];

const BOT_TAB_PURPOSE: Record<BotTab, string> = {
  commands: "Commands the bot answers in chat — yours, the built-ins, hooks, and quotes.",
  shoutouts: "Shout out another streamer with !so and play a clip from their channel.",
  timers: "Messages the bot posts on a timer while you stream. These are chat timers — sound timers live in Alerts & Rewards.",
  moderation: "Chat filters and moderation tools live in Chat → Safety.",
  "import-export": "Your whole bot configuration in one file — download it any time.",
};

type BotSection = BotSnapshot["platforms"][number];

/** The connection word a platform row shows, from the section the bot sent. */
function platformConnectionWord(section: BotSection): "Connected" | "Reconnecting" | "Not connected" {
  if (section.connected) return "Connected";
  if (/reconnect/i.test(section.status)) return "Reconnecting";
  return "Not connected";
}

/** Who the bot posts as on one platform, in the status header's words. */
function postingIdentity(section: BotSection): string {
  if (section.accountMode === "channel") return "posting as your channel account";
  const account = section.separateAccount ?? section.account;
  return account ? `posting as ${account}` : "posting as your bot account";
}

/**
 * The tab that holds the section a link names. An old link to one of Bot's
 * panes is turned into an anchor by `botAnchorFrom`, so the anchor names below
 * are the same ones the sections carry.
 */
function tabForAnchor(anchor: string, showTwitch: boolean): BotTab {
  if (anchor === "shoutouts") return showTwitch ? "shoutouts" : "commands";
  if (anchor === "automation") return showTwitch ? "shoutouts" : "timers";
  if (anchor === "moderation" || anchor === "filters") return "moderation";
  return "commands";
}

/**
 * Bot is a tabbed workspace under one header. The tabs, in order, are
 * Commands (the default), Shoutouts (only while Twitch is on), Timers,
 * Moderation, and Import / Export. Every panel stays mounted; the inactive ones
 * are hidden so a tab switch never throws away an unsaved editor draft.
 *
 * A link names a section with `anchor`. The page first selects the tab that
 * holds that section, then scrolls to `[data-bot-anchor]` and hands the anchor
 * back. The anchor names do not change with the tabs: `shoutouts` is the
 * Shoutouts tab (or Commands without Twitch), `automation` is Shoutouts when it
 * is shown and Timers otherwise, and `moderation` or `filters` is Moderation.
 * Any other non-null anchor is on the Commands tab.
 */
export function BotView({
  enabledIds,
  anchor = null,
  onAnchorHandled,
  onOpenOverlay,
  onOpenEvents,
  onOpenSafety,
}: {
  enabledIds?: readonly string[];
  /** The section a link names, by its `data-bot-anchor`. The page selects its tab, scrolls to it, and hands it back. */
  anchor?: string | null;
  /** The page put `anchor` in view, or found it is not on the page. The host can let the anchor go. */
  onAnchorHandled?: () => void;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  onOpenEvents?: (pane: EventsPane) => void;
  /** Opens the Safety rail on the Chat view. The page's pointer to where moderation moved uses it. */
  onOpenSafety?: () => void;
}) {
  const enabled = enabledIds ?? visiblePlatforms().map((entry) => entry.id);
  const showTwitch = enabled.includes("twitch");
  const showYoutube = enabled.includes("youtube");
  const [state, setState] = useState<BotSnapshot>(IDLE_BOT);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [response, setResponse] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [level, setLevel] = useState("everyone");
  const [cooldown, setCooldown] = useState("5");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"embedded" | "server">("embedded");
  const showKick = enabled.includes("kick");
  const [commandTwitch, setCommandTwitch] = useState(showTwitch || (!showYoutube && !showKick));
  const [commandYoutube, setCommandYoutube] = useState(showYoutube && !showTwitch && !showKick);
  const [commandKick, setCommandKick] = useState(showKick && !showTwitch && !showYoutube);
  const [keywords, setKeywords] = useState("");
  const [shoutout, setShoutout] = useState<ShoutoutSettings>(defaultShoutout());
  const [quoteImport, setQuoteImport] = useState("");
  const [hookName, setHookName] = useState("");
  const [hookTrigger, setHookTrigger] = useState("ask");
  const [hookKeywords, setHookKeywords] = useState("");
  const [hookUrl, setHookUrl] = useState("");
  const [hookSecret, setHookSecret] = useState("");
  const [hookTimeout, setHookTimeout] = useState("5000");
  const [hookCooldown, setHookCooldown] = useState("5");
  const [hookUserCooldown, setHookUserCooldown] = useState("15");
  const [hookLevel, setHookLevel] = useState("everyone");
  const [hookReply, setHookReply] = useState<"none" | "chat">("none");
  const [hookEnabled, setHookEnabled] = useState(false);
  const [hookAllowBroadcaster, setHookAllowBroadcaster] = useState(false);
  const [hookId, setHookId] = useState("");
  const [hookNote, setHookNote] = useState("");
  const extrasReady = useRef(false);
  const root = useRef<HTMLElement>(null);

  const [tab, setTab] = useState<BotTab>(() => (anchor ? tabForAnchor(anchor, showTwitch) : "commands"));
  const [tabAnchor, setTabAnchor] = useState<string | null>(anchor);
  // A new anchor selects the tab that holds its section before the scroll effect
  // below runs. Adjusting the state during render is React's pattern for a prop
  // that changes a selection; it keeps the section's panel visible when it is
  // scrolled to, and it leaves the tab alone when the anchor is null.
  if (anchor !== tabAnchor) {
    setTabAnchor(anchor);
    if (anchor) setTab(tabForAnchor(anchor, showTwitch));
  }
  // The Shoutouts tab is only there while Twitch is on. If it is selected and
  // Twitch is off, the page shows Commands instead.
  const activeTab: BotTab = tab === "shoutouts" && !showTwitch ? "commands" : tab;

  const botToken = useRef(0);

  function takeBot(next: BotSnapshot): void {
    setState(next);
    if (!extrasReady.current) {
      extrasReady.current = true;
      setShoutout(next.shoutout);
    }
  }

  async function refresh(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    const bot = botToken.current;
    const next = await bridge.botState();
    if (bot === botToken.current) takeBot(next);
  }

  useEffect(() => {
    let stop = false;
    let timer = 0;
    const unsubscribe = api()?.onEvent((event) => {
      if (stop) return;
      if (event.type === "bot") {
        botToken.current += 1;
        takeBot(event.snapshot);
      }
    });
    void api()?.botLink().then((link) => {
      if (stop) return;
      setMode(link.mode);
      // The bot process on another computer does not push. Ask while this page is open and the window is visible.
      if (link.mode !== "server") return;
      timer = window.setInterval(() => {
        if (document.visibilityState === "hidden") return;
        void refresh().catch(() => undefined);
      }, 2000);
    });
    void refresh().catch((err: unknown) => {
      if (!stop) setError(err instanceof Error ? err.message : "Bot is unavailable.");
    });
    return () => {
      stop = true;
      unsubscribe?.();
      if (timer) window.clearInterval(timer);
    };
  }, []);

  // A link that names a section of this page (the shoutouts section, an old
  // link to the Automation pane or to Moderation) first selected the tab that
  // holds it above, then puts the section in view and hands the anchor back,
  // so the next link to the same section fires again. Every panel is mounted,
  // so the section a cold switch to Bot names is there on the first render,
  // before the bot's first answer.
  useEffect(() => {
    if (!anchor) return;
    const node = root.current?.querySelector(`[data-bot-anchor="${anchor}"]`);
    if (node && "scrollIntoView" in node) node.scrollIntoView({ block: "start" });
    onAnchorHandled?.();
  }, [anchor, onAnchorHandled]);

  async function run(work: () => Promise<BotSnapshot>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      setState(await work());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That bot change failed.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function resetCommandForm(): void {
    setEditingId("");
    setName("");
    setResponse("");
    setKeywords("");
    setLevel("everyone");
    setCooldown("5");
    setCommandTwitch(showTwitch || (!showYoutube && !showKick));
    setCommandYoutube(showYoutube && !showTwitch && !showKick);
    setCommandKick(showKick && !showTwitch && !showYoutube);
    setAdding(false);
  }

  function editCommand(command: BotSnapshot["commands"][number]): void {
    const checks = checksFromTarget(command.platforms);
    setEditingId(command.id);
    setName(command.name);
    setResponse(command.response);
    setLevel(command.level);
    setCooldown(String(command.cooldownSec));
    setKeywords((command.keywords ?? []).join(", "));
    setCommandTwitch(checks.twitch);
    setCommandYoutube(checks.youtube);
    setCommandKick(checks.kick);
    setAdding(true);
  }

  const timersLibrary = (
    <BotLibrary
      part="timers"
      state={state}
      busy={busy}
      run={run}
      setError={setError}
      shoutout={shoutout}
      setShoutout={setShoutout}
      quoteImport={quoteImport}
      setQuoteImport={setQuoteImport}
      blockedWords={state.filters.blacklist}
      onOpenEvents={() => onOpenEvents?.("alerts")}
      filtersReady={state.status !== "Starting the bot…"}
      enabledIds={enabled}
      onOpenOverlay={onOpenOverlay}
    />
  );
  const shownTabs = BOT_TABS.filter((entry) => entry.id !== "shoutouts" || showTwitch);

  return (
    <section className="bot-page" ref={root}>
      <header className="redeem-bar">
        <div>
          <h2>Bot</h2>
        </div>
        <p className={botConnectionTone(state.connected, Boolean(error), state.status)} data-testid="bot-connection">
          {state.connected ? `Connected as ${state.botLogin}` : "Not connected"}. {mode === "server" ? "The bot is on your server." : "The bot is on this computer."}
        </p>
        {showTwitch ? (
          <button type="button" className="ghost" data-testid="bot-mod-portal" disabled={!state.portalUrl} onClick={() => void api()?.openExternal(state.portalUrl)}>
            Open mod portal
          </button>
        ) : null}
      </header>
      <p className="form-note" data-testid="bot-status">{state.status}</p>
      {error ? <p className="form-error">{error}</p> : null}
      <div className="bot-platforms">
        {state.platforms.map((section) => (
          <div className="bot-platform-row" data-testid={`bot-platform-${section.id}`} key={section.id}>
            <span className="bot-platform-label">{section.label}</span>
            <span className={botConnectionTone(section.connected, false, section.status)}>
              {postingIdentity(section)} · {platformConnectionWord(section)}
              {section.status ? ` — ${section.status}` : ""}
            </span>
            {section.id === "twitch" && section.moderator !== null ? (
              <span className={section.moderator ? "bot-mod-state" : "bot-mod-state bad"} data-testid="bot-mod-state">
                {section.moderator ? "Bot is a moderator" : "Bot is NOT a moderator"}
              </span>
            ) : null}
            {section.id === "twitch" && section.moderator === false ? (
              <span className="bot-mod-fix" data-testid="bot-mod-fix">
                Type /mod {state.botLogin} in your Twitch chat to make the bot a moderator.
              </span>
            ) : null}
          </div>
        ))}
      </div>

      <SubNav
        label="Bot"
        className="bot-sub"
        testId="bot-tabs"
        items={shownTabs}
        value={activeTab}
        itemTestId={(id) => `bot-tab-${id}`}
        onChange={setTab}
      />
      {/* All tab panels stay mounted. The inactive ones are hidden rather than
          unmounted: TimerEditor and the other editors hold unsaved drafts, and
          switching tabs must never discard an edit. `.bot-tab-panel[hidden]`
          turns the panel's display off, because `.bot-card` sets display: grid,
          which would otherwise outrank the browser's own [hidden] rule. */}
      <div className="bot-tab-panel" data-testid="bot-tab-panel-commands" hidden={activeTab !== "commands"}>
        <p className="form-note" data-testid="bot-tab-purpose-commands">{BOT_TAB_PURPOSE.commands}</p>
        <section className="bot-card" data-testid="bot-commands">
        <h3 title="Your commands, the built-in commands, chat hooks, and the quote library.">Commands</h3>
        <ul className="tts-list">
          {state.commands.length === 0 ? <li>No commands yet.</li> : null}
          {state.commands.map((command) => (
            <li key={command.id}>
              <p className="tts-line">
                <strong>!{command.name}</strong>
                <span>
                  {commandAudienceLabel(command.level)} · {platformLabel(command.platforms)} · {command.count} uses · {command.cooldownSec}s
                </span>
              </p>
              <PlatformChecks
                target={command.platforms}
                disabled={busy}
                enabledIds={enabled}
                onChange={(platforms) => void run(() => api()!.botSaveCommand({ ...command, platforms }))}
              />
              <p>{command.response}</p>
              {command.keywords && command.keywords.length > 0 ? <p className="form-note">Keywords: {command.keywords.join(", ")}</p> : null}
              <div className="form-actions">
                <button type="button" className="ghost" disabled={busy} onClick={() => editCommand(command)}>
                  Edit
                </button>
                <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.botDeleteCommand(command.id))}>
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
        <button type="button" className="primary" data-testid="add-command" disabled={busy || adding} onClick={() => setAdding(true)}>
          Add command
        </button>
        {adding ? (
        <>
        <div className="custom-offset">
          <label>
            Name
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="name" />
          </label>
          <label>
            Who can use it
            <select value={level} onChange={(event) => setLevel(event.target.value)}>
              <option value="everyone">Everyone</option>
              <option value="sub">Subscriber</option>
              <option value="vip">VIP</option>
              <option value="mod">Moderator</option>
              <option value="broadcaster">Broadcaster</option>
            </select>
          </label>
          <label>
            Cooldown seconds
            <input value={cooldown} onChange={(event) => setCooldown(event.target.value)} />
          </label>
        </div>
        <label>
          Keywords
          <input value={keywords} onChange={(event) => setKeywords(event.target.value)} placeholder="Optional words that also run this" />
        </label>
        <label>
          Response
          <textarea
            value={response}
            onChange={(event) => setResponse(event.target.value)}
            placeholder="Hello {user}"
          />
        </label>
        <PlatformChecks enabledIds={enabled} target={targetFromChecks(commandTwitch, commandYoutube, commandKick)} disabled={busy} onChange={(platforms) => { const next = checksFromTarget(platforms); setCommandTwitch(next.twitch); setCommandYoutube(next.youtube); setCommandKick(next.kick); }} />
        <p className="form-note">A keyword fires when that word or phrase appears in a normal message. The cooldown above stops it repeating.</p>
        <details className="more-disclosure">
          <summary>Variables</summary>
          <p className="form-note">{"{user}"} is who typed it. {"{touser}"} is the name after the command, and {"{1}"} is the first word. {"{count}"} is how many times it has run. {"{uptime}"}, {"{game}"}, {"{title}"}, and {"{followage}"} come from the stream. {"{random.chatter}"} picks someone in chat. {"{random:yes|no}"} picks one of the choices.</p>
        </details>
        <div className="form-actions">
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => {
              const existing = editingId ? state.commands.find((item) => item.id === editingId) : undefined;
              void run(() =>
                api()!.botSaveCommand({
                  id: existing?.id,
                  name,
                  response,
                  level,
                  keywords: keywords.split(",").map((item) => item.trim()).filter(Boolean),
                  cooldownSec: Number(cooldown) || 0,
                  userCooldownSec: existing?.userCooldownSec ?? 15,
                  enabled: existing ? existing.enabled : true,
                  aliases: existing?.aliases,
                  platforms: targetFromChecks(commandTwitch, commandYoutube, commandKick),
                }),
              ).then((ok) => {
                if (!ok) return;
                resetCommandForm();
              });
            }}
          >
            Save command
          </button>
          <button type="button" className="ghost" disabled={busy} onClick={() => resetCommandForm()}>Cancel</button>
        </div>
        </>
        ) : null}
        <details className="more-disclosure">
          <summary>Built-in commands</summary>
          !permit, !timeout, !ban, !unban, !commands, !cmds, !followage, !accountage, !so, !quote.
        </details>
      </section>


      <BotHooks
        state={state}
        busy={busy}
        run={run}
        hookName={hookName} setHookName={setHookName}
        hookTrigger={hookTrigger} setHookTrigger={setHookTrigger}
        hookKeywords={hookKeywords} setHookKeywords={setHookKeywords}
        hookUrl={hookUrl} setHookUrl={setHookUrl}
        hookSecret={hookSecret} setHookSecret={setHookSecret}
        hookTimeout={hookTimeout} setHookTimeout={setHookTimeout}
        hookCooldown={hookCooldown} setHookCooldown={setHookCooldown}
        hookUserCooldown={hookUserCooldown} setHookUserCooldown={setHookUserCooldown}
        hookLevel={hookLevel} setHookLevel={setHookLevel}
        hookReply={hookReply} setHookReply={setHookReply}
        hookEnabled={hookEnabled} setHookEnabled={setHookEnabled}
        hookAllowBroadcaster={hookAllowBroadcaster} setHookAllowBroadcaster={setHookAllowBroadcaster}
        hookId={hookId} setHookId={setHookId}
        hookNote={hookNote} setHookNote={setHookNote}
      />
      <BotLibrary
        part="quotes"
        state={state}
        busy={busy}
        run={run}
        setError={setError}
        shoutout={shoutout}
        setShoutout={setShoutout}
        quoteImport={quoteImport}
        setQuoteImport={setQuoteImport}
        blockedWords={state.filters.blacklist}
        filtersReady={state.status !== "Starting the bot…"}
        enabledIds={enabled}
      />
      </div>

      {showTwitch ? (
        <div className="bot-tab-panel" data-testid="bot-tab-panel-shoutouts" hidden={activeTab !== "shoutouts"}>
          <p className="form-note" data-testid="bot-tab-purpose-shoutouts">{BOT_TAB_PURPOSE.shoutouts}</p>
          <div className="bot-group" data-bot-anchor="automation">
            <BotLibrary
              part="shoutouts"
              state={state}
              busy={busy}
              run={run}
              setError={setError}
              shoutout={shoutout}
              setShoutout={setShoutout}
              quoteImport={quoteImport}
              setQuoteImport={setQuoteImport}
              blockedWords={state.filters.blacklist}
              filtersReady={state.status !== "Starting the bot…"}
              enabledIds={enabled}
              onOpenOverlay={onOpenOverlay}
            />
          </div>
        </div>
      ) : null}

      <div className="bot-tab-panel" data-testid="bot-tab-panel-timers" hidden={activeTab !== "timers"}>
        <p className="form-note" data-testid="bot-tab-purpose-timers">{BOT_TAB_PURPOSE.timers}</p>
        {showTwitch ? timersLibrary : (
          <div className="bot-group" data-bot-anchor="automation">
            {timersLibrary}
          </div>
        )}
      </div>

      <div className="bot-tab-panel" data-testid="bot-tab-panel-moderation" hidden={activeTab !== "moderation"}>
        <p className="form-note" data-testid="bot-tab-purpose-moderation">{BOT_TAB_PURPOSE.moderation}</p>
        <h3 title="Moderation lives in Chat → Safety; this tab points there.">Moderation</h3>
        <section className="bot-card" data-testid="bot-moderation-moved" data-bot-anchor="moderation">
          <p>Moderation moved. Shield mode, chat settings, blocked terms, unban requests, and the mod log now live in Chat → Safety.</p>
          <button type="button" className="ghost" data-testid="bot-open-safety" onClick={() => onOpenSafety?.()}>
            Open Safety
          </button>
        </section>
      </div>

      <div className="bot-tab-panel" data-testid="bot-tab-panel-import-export" hidden={activeTab !== "import-export"}>
        <p className="form-note" data-testid="bot-tab-purpose-import-export">{BOT_TAB_PURPOSE["import-export"]}</p>
        <section className="bot-card">
          <h3 title="Download the bot's saved configuration as one JSON file.">Import / Export</h3>
          <div className="tts-actions">
            <button
              type="button"
              className="ghost"
              data-testid="bot-download-config"
              disabled={busy}
              onClick={() => {
                void api()?.botExport().then((config) => {
                  const blob = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
                  const link = document.createElement("a");
                  link.href = URL.createObjectURL(blob);
                  link.download = brand.exportFile;
                  link.click();
                });
              }}
            >
              Download config
            </button>
          </div>
        </section>
      </div>
    </section>
  );
}
