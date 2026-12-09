import { api } from "../api";
import { useEffect, useRef, useState } from "react";
import { brand } from "../../shared/brand";
import type { BotSnapshot } from "../../shared/api";
import type { YoutubeDeskState } from "../../shared/youtube/desk-state";
import { defaultShoutout, defaultThanks, type ShoutoutSettings, type ThanksSettings } from "../../shared/bot-model";
import { visiblePlatforms } from "../../shared/platform/selection";
import { checksFromTarget, targetFromChecks } from "../../shared/platform/target";
import { BotHooks } from "./bot-hooks";
import { BotLibrary } from "./bot-library";
import { PlatformCard, PlatformChecks, botConnectionTone, platformLabel } from "./bot-editors";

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
  quotes: [],
  hooks: [],
  thanks: defaultThanks(),
  shoutout: defaultShoutout(),
};

const EMPTY_DESK: YoutubeDeskState = {
  connected: false,
  account: null,
  channelId: null,
  scopes: [],
  status: "",
  login: null,
  purpose: null,
  reconnect: null,
};

export function BotView({ enabledIds, onOpenGoogleClient }: { enabledIds?: readonly string[]; onOpenGoogleClient?: () => void } = {}) {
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
  const [desk, setDesk] = useState<YoutubeDeskState>(EMPTY_DESK);
  const showKick = enabled.includes("kick");
  const [commandTwitch, setCommandTwitch] = useState(showTwitch || (!showYoutube && !showKick));
  const [commandYoutube, setCommandYoutube] = useState(showYoutube && !showTwitch && !showKick);
  const [commandKick, setCommandKick] = useState(showKick && !showTwitch && !showYoutube);
  const [keywords, setKeywords] = useState("");
  const [thanks, setThanks] = useState<ThanksSettings>(defaultThanks());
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
  const deskToken = useRef(0);

  function takeBot(next: BotSnapshot): void {
    setState(next);
    if (!extrasReady.current) {
      extrasReady.current = true;
      setThanks(next.thanks);
      setShoutout(next.shoutout);
    }
  }

  async function refresh(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    const bot = botToken.current;
    const desk = deskToken.current;
    const [next, youtube] = await Promise.all([bridge.botState(), bridge.youtubeDeskState()]);
    if (bot === botToken.current) takeBot(next);
    if (desk === deskToken.current) setDesk(youtube);
  }

  useEffect(() => {
    let stop = false;
    let timer = 0;
    const unsubscribe = api()?.onEvent((event) => {
      if (stop) return;
      if (event.type === "bot") {
        botToken.current += 1;
        takeBot(event.snapshot);
      } else if (event.type === "youtube-desk") {
        deskToken.current += 1;
        setDesk(event.desk);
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

  const twitch = state.platforms.find((platform) => platform.id === "twitch");
  const youtube = state.platforms.find((platform) => platform.id === "youtube");
  const youtubeLogin = state.youtubeLogin ?? (desk.purpose === "bot" ? desk.login : null);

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
      <details className="more-disclosure">
        <summary>Connection</summary>
      <p>{state.status}</p>
      {error ? <p className="form-error">{error}</p> : null}
      {showTwitch && state.login ? (
        <div className="banner">
          <p>
            Approve <strong>{state.login.userCode}</strong>. Use the bot account, not your channel account.
          </p>
        </div>
      ) : null}
      <div className="tts-actions">
        {showTwitch ? (
          <button type="button" className="primary" disabled={busy} onClick={() => void run(() => api()!.botLogin())}>
            Connect bot account
          </button>
        ) : null}
        {showTwitch ? (
          <button type="button" className="ghost" disabled={busy || !state.botLogin} onClick={() => void run(() => api()!.botLogout())}>
            Log out bot
          </button>
        ) : null}
        <button
          type="button"
          className="ghost"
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
          <a href={state.portalUrl || "#"} onClick={(event) => event.preventDefault()}>
            <button type="button" className="ghost" disabled={!state.portalUrl} onClick={() => void api()?.openExternal(state.portalUrl)}>
              Open mod portal
            </button>
          </a>
        ) : null}
      </div>
      {showTwitch ? (
        <p className="form-note">Mod the bot in your channel. The bot redirect is with the Twitch app steps in Settings.</p>
      ) : null}

      {showTwitch ? (
      <PlatformCard
        title="Twitch"
        status={twitch?.status || state.status}
        connected={twitch?.connected ?? state.connected}
        account={twitch?.account ?? state.botLogin}
        accountMode={twitch?.accountMode ?? "bot"}
        busy={busy}
        quiet
        onMode={(channel) => void run(() => api()!.botSaveAccounts({ twitch: channel ? "channel" : "bot" }))}
      />
      ) : null}

      {showYoutube ? (
      <PlatformCard
        title="YouTube"
        status={youtube?.status || "YouTube bot is idle."}
        connected={youtube?.connected ?? false}
        account={youtube?.account ?? null}
        accountMode={youtube?.accountMode ?? "bot"}
        busy={busy}
        onMode={(channel) => void run(() => api()!.botSaveAccounts({ youtube: channel ? "channel" : "bot" }))}
      >
        <p className="form-note">
          Channel account: {desk.account || "Not connected"}. {desk.status} The Google client ID and secret are in Settings → Accounts, under YouTube.
        </p>
        {onOpenGoogleClient ? (
          <button type="button" className="ghost" onClick={onOpenGoogleClient}>
            Open Google client
          </button>
        ) : null}
        {desk.login && desk.purpose === "desk" ? (
          <div className="banner">
            <p>Approve YouTube for the channel account in the browser.</p>
            <button type="button" className="primary" onClick={() => void api()?.openExternal(desk.login!.verificationUri)}>
              Open Google
            </button>
          </div>
        ) : null}
        {youtubeLogin ? (
          <div className="banner">
            <p>Approve YouTube for the bot account in the browser.</p>
            <button type="button" className="primary" onClick={() => void api()?.openExternal(youtubeLogin.verificationUri)}>
              Open Google
            </button>
          </div>
        ) : null}
        <div className="tts-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void run(async () => { await api()!.youtubeConnect(); return api()!.botState(); })}>
            {desk.reconnect ? "Reconnect" : "Connect channel account"}
          </button>
          <button type="button" className="ghost" disabled={busy || !desk.connected} onClick={() => void run(async () => { await api()!.youtubeLogout(); return api()!.botState(); })}>
            Log out channel
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void run(() => api()!.botYoutubeLogin())}>
            Connect bot account
          </button>
          <button type="button" className="ghost" disabled={busy || !youtube?.separateAccount} onClick={() => void run(() => api()!.botYoutubeLogout())}>
            Log out bot account
          </button>
        </div>
        <p className="count">Who posts is chosen above. The Google client ID and secret are in Settings → Accounts, under YouTube.</p>
      </PlatformCard>
      ) : null}
      </details>

      <section className="bot-card">
        <h3>Commands</h3>
        <ul className="tts-list">
          {state.commands.length === 0 ? <li>No commands yet.</li> : null}
          {state.commands.map((command) => (
            <li key={command.id}>
              <p className="tts-line">
                <strong>!{command.name}</strong>
                <span>
                  {command.level} · {platformLabel(command.platforms)} · {command.count} uses · {command.cooldownSec}s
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
        <p className="form-note">A keyword fires when that word or phrase appears in a normal message. The cooldown above stops it repeating. Variables: {"{user}"} {"{touser}"} {"{1}"} {"{count}"} {"{uptime}"} {"{game}"} {"{title}"} {"{followage}"} {"{random.chatter}"} {"{random:yes|no}"} {"{random:{user} is better|{touser} is better}"}</p>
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
        state={state}
        busy={busy}
        run={run}
        setError={setError}
        shoutout={shoutout}
        setShoutout={setShoutout}
        quoteImport={quoteImport}
        setQuoteImport={setQuoteImport}
        thanks={thanks}
        setThanks={setThanks}
        blockedWords={state.filters.blacklist}
        filtersReady={state.status !== "Starting the bot…"}
        enabledIds={enabled}
      />
    </section>
  );
}
