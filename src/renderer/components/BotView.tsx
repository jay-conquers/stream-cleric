import { api } from "../api";
import { useEffect, useRef, useState } from "react";
import { brand } from "../../shared/brand";
import type { BotSnapshot } from "../../shared/api";
import { defaultShoutout, defaultThanks, type ShoutoutSettings } from "../../shared/bot-model";
import type { SharedBlockedWords } from "../../shared/blocked-words";
import { BOT_PANES, type BotPane, type EventsPane } from "../../shared/desk-tabs";
import { visiblePlatforms } from "../../shared/platform/selection";
import { checksFromTarget, targetFromChecks } from "../../shared/platform/target";
import type { ModAction } from "../../shared/types";
import { BotHooks } from "./bot-hooks";
import { BotLibrary } from "./bot-library";
import { ModLogPanel } from "./ModLogPanel";
import { UnbanQueuePanel } from "./UnbanQueuePanel";
import { ChatSettingsPanel } from "./ChatSettingsPanel";
import { ShieldModePanel } from "./ShieldModePanel";
import { BlockedTermsPanel } from "./BlockedTermsPanel";
import type { UnbanRequest } from "../../shared/unban-requests";
import type { ChatSettingsView, ShieldModeView } from "../../shared/chat-settings";
import type { BlockedTerm } from "../../shared/blocked-terms";
import type { OverlayFocus } from "./OverlayJump";
import { PlatformChecks, botConnectionTone, commandAudienceLabel, platformLabel } from "./bot-editors";
import { SubNav } from "./SubNav";

const EMPTY: BotSnapshot = {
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

export function BotView({
  enabledIds,
  pane = "commands",
  anchor = null,
  onPane,
  onOpenOverlay,
  onOpenEvents,
  onOpenSpeech,
  onOpenAsk,
  modLog,
  unbanQueue,
  modSettings,
  blockedTerms,
  initialShared = null,
}: {
  enabledIds?: readonly string[];
  pane?: BotPane;
  anchor?: string | null;
  onPane?: (pane: BotPane, anchor?: string) => void;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  onOpenEvents?: (pane: EventsPane) => void;
  onOpenSpeech?: () => void;
  onOpenAsk?: () => void;
  modLog?: {
    actions: ModAction[];
    enabled: boolean;
    enabledIds?: readonly string[];
    twitchMissingReadScopes: boolean;
    youtubeConnected: boolean;
  };
  unbanQueue?: {
    requests: UnbanRequest[];
    canResolve: boolean;
  };
  modSettings?: {
    settings: ChatSettingsView | null;
    shield: ShieldModeView | null;
    canManageSettings: boolean;
    canManageShield: boolean;
  };
  blockedTerms?: {
    terms: BlockedTerm[];
    canManage: boolean;
  };
  /** Skips the first load in tests. */
  initialShared?: SharedBlockedWords | null;
}) {
  const enabled = enabledIds ?? visiblePlatforms().map((entry) => entry.id);
  const showTwitch = enabled.includes("twitch");
  const showYoutube = enabled.includes("youtube");
  const [state, setState] = useState<BotSnapshot>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [response, setResponse] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [level, setLevel] = useState("everyone");
  const [cooldown, setCooldown] = useState("5");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"embedded" | "server">("embedded");
  const [shared, setShared] = useState<SharedBlockedWords | null>(initialShared);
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

  async function saveShared(next: SharedBlockedWords): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      setShared(await bridge.saveBlockedWords({ ...next, migrated: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Blocked words were not saved.");
    } finally {
      setBusy(false);
    }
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
    const loadBlocked = api()?.blockedWords;
    if (loadBlocked) void loadBlocked().then((next) => {
      if (!stop) setShared(next);
    }).catch(() => undefined);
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

  useEffect(() => {
    if (!anchor) return;
    const node = document.querySelector(`[data-bot-anchor="${anchor}"]`);
    if (node && "scrollIntoView" in node) node.scrollIntoView({ block: "start" });
  }, [anchor, pane]);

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

  function openPane(next: BotPane, nextAnchor?: string): void {
    onPane?.(next, nextAnchor);
  }

  return (
    <section className="bot-page">
      <header className="redeem-bar">
        <div>
          <h2>Bot</h2>
        </div>
        <p className={botConnectionTone(state.connected, Boolean(error), state.status)} data-testid="bot-connection">
          {state.connected ? `Connected as ${state.botLogin}` : "Not connected"}. {mode === "server" ? "The bot is on your server." : "The bot is on this computer."}
        </p>
      </header>
      <p className="form-note" data-testid="bot-status">{state.status}</p>
      {error ? <p className="form-error">{error}</p> : null}
      <SubNav
        label="Bot"
        className="bot-sub"
        testId="bot-sub"
        items={BOT_PANES}
        value={pane}
        itemTestId={(id) => `bot-pane-${id}`}
        onChange={openPane}
      />

      {pane === "commands" ? (
      <>
      <section className="bot-card" data-testid="other-chat-commands">
        <h3>Other chat commands</h3>
        <p className="form-note">Custom commands, !quote, and chat hooks are edited on this page. These open commands that are set on their own pages.</p>
        <div className="tts-actions">
          <button type="button" className="text-button" data-testid="jump-shoutout" onClick={() => openPane("automation", "shoutouts")}>
            !so · Shoutouts
          </button>
          <button type="button" className="text-button" data-testid="jump-tts" onClick={() => onOpenSpeech?.()}>
            !tts · Who can use !tts
          </button>
          <button type="button" className="text-button" data-testid="jump-ask" onClick={() => onOpenAsk?.()}>
            Ask
          </button>
          <button type="button" className="text-button" data-testid="jump-actions" onClick={() => onOpenEvents?.("actions")}>
            Custom action commands
          </button>
        </div>
      </section>
      <section className="bot-card" data-testid="bot-commands">
        <h3>Commands</h3>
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
        {showTwitch ? (
          <button type="button" className="ghost" data-testid="bot-mod-portal" disabled={!state.portalUrl} onClick={() => void api()?.openExternal(state.portalUrl)}>
            Open mod portal
          </button>
        ) : null}
      </div>
      </>
      ) : null}

      {pane === "automation" ? (
      <BotLibrary
        part="automation"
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
      ) : null}

      {pane === "moderation" ? (
      <>
      {showTwitch ? (
        <>
          <ShieldModePanel shield={modSettings?.shield ?? null} canManage={modSettings?.canManageShield ?? false} />
          <ChatSettingsPanel settings={modSettings?.settings ?? null} canManage={modSettings?.canManageSettings ?? false} />
          <BlockedTermsPanel terms={blockedTerms?.terms ?? []} canManage={blockedTerms?.canManage ?? false} />
        </>
      ) : null}
      <BotLibrary
        part="moderation"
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
        shared={shared}
        onShared={(next) => void saveShared({ ...next, migrated: true })}
      />
      {showTwitch ? <UnbanQueuePanel requests={unbanQueue?.requests ?? []} canResolve={unbanQueue?.canResolve ?? false} /> : null}
      <ModLogPanel
        actions={modLog?.actions ?? []}
        enabled={modLog?.enabled ?? true}
        enabledIds={modLog?.enabledIds ?? enabled}
        twitchMissingReadScopes={modLog?.twitchMissingReadScopes ?? false}
        youtubeConnected={modLog?.youtubeConnected ?? false}
      />
      </>
      ) : null}
    </section>
  );
}
