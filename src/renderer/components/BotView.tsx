import { api } from "../api";
import { useEffect, useRef, useState } from "react";
import { brand } from "../../shared/brand";
import type { ActionsScreen, BotSnapshot } from "../../shared/api";
import { validateRules, type EditorRule } from "../../shared/actions-form";
import type { AskProfile } from "../../shared/ask-ai";
import type { AskProfileView, AskScreen } from "../../shared/ask-desk";
import { defaultShoutout, defaultThanks, type ShoutoutAudience, type ShoutoutSettings } from "../../shared/bot-model";
import type { EventsPane } from "../../shared/desk-tabs";
import type { ImportPreview } from "../../shared/import-preview";
import type { BuiltinTtsSettings } from "../../shared/tts-builtin";
import type { TtsPanel } from "../../shared/tts";
import { CheckRow } from "./CheckRow";
import { visiblePlatforms } from "../../shared/platform/selection";
import { checksFromTarget, targetFromChecks } from "../../shared/platform/target";
import { BotHooks } from "./bot-hooks";
import { BotLibrary } from "./bot-library";
import type { OverlayFocus } from "./OverlayJump";
import { SubNav } from "./SubNav";
import { PlatformChecks, botConnectionTone, commandAudienceLabel, platformLabel } from "./bot-editors";
import type { AuthState, ConnectionStatus, ModAction } from "../../shared/types";
import type { SharedBlockedWords } from "../../shared/blocked-words";
import type { BlockedTerm } from "../../shared/blocked-terms";
import { canManageBlockedTerms } from "../../shared/blocked-terms";
import type { ChatSettingsView, ShieldModeView } from "../../shared/chat-settings";
import { canManageChatSettings, canManageShieldMode } from "../../shared/chat-settings";
import type { UnbanRequest } from "../../shared/unban-requests";
import { canManageUnbanRequests } from "../../shared/unban-requests";
import { twitchLoginMissesReadScopes } from "../../shared/scopes";
import { youtubeModLogConnected } from "../../shared/moderation";
import { PROTECTION_LEVELS, protectionPatch, protectionPresetOf } from "../../shared/protection";
import { BlockedTermsPanel } from "./BlockedTermsPanel";
import { ChatSettingsPanel } from "./ChatSettingsPanel";
import { ImportPreviewPanel } from "./ImportPreviewPanel";
import { BotLogView } from "./BotLogView";
import { ShieldModePanel } from "./ShieldModePanel";
import { UnbanQueuePanel } from "./UnbanQueuePanel";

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
    links: { enabled: false, action: "delete", timeoutSec: 30, exemptRegulars: true },
    caps: { enabled: false, minLength: 20, maxPercent: 80, action: "delete", timeoutSec: 30, exemptRegulars: true },
    symbols: { enabled: false, minLength: 20, maxPercent: 70, action: "delete", timeoutSec: 30, exemptRegulars: true },
    permitSec: 60,
    platforms: "twitch",
    blacklistExemptRegulars: true,
    presetDecided: false,
  },
  log: [],
  changes: [],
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
  regulars: [],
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
  moderation: "Keep chat clean: word filters, link and caps rules, shield mode, and the mod log.",
  "import-export": "Bring your setup from another bot, or take yours with you in one file.",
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

type CommandView = "custom" | "default" | "quotes";

const COMMAND_VIEWS: readonly { id: CommandView; label: string }[] = [
  { id: "custom", label: "Custom" },
  { id: "default", label: "Default" },
  { id: "quotes", label: "Quotes" },
];

/**
 * What a command's response can use, from `packages/bot/src/template.ts`. The
 * editor shows one row per token and inserts the token where the cursor is.
 */
const COMMAND_VARIABLES: readonly { token: string; what: string }[] = [
  { token: "{user}", what: "who typed it" },
  { token: "{touser}", what: "the name after the command" },
  { token: "{count}", what: "how many times this command has run" },
  { token: "{uptime}", what: "how long the stream has been live" },
  { token: "{game}", what: "the game or category being streamed" },
  { token: "{title}", what: "the stream title" },
  { token: "{followage}", what: "how long the viewer has followed" },
  { token: "{amount}", what: "the first word after the command" },
  { token: "{1}", what: "the first word after the command (and {2}, {3} for the next ones)" },
  { token: "{random.chatter}", what: "a random viewer in chat" },
  { token: "{random: a|b}", what: "picks one of the choices" },
  { token: "{random: 1-20}", what: "a random number in the range" },
];

/** A comma-separated field as a saved list: trim each item, drop the empties. */
function splitList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** One built-in command, as a reference row. */
interface BuiltInRow {
  name: string;
  /** A second name the same command answers to. */
  also?: string;
  what: string;
}

/** Built-in commands grouped by the job they do. */
interface BuiltInGroup {
  title: string;
  /** Who may run the group's commands. Left out when everyone can. */
  who?: string;
  commands: readonly BuiltInRow[];
  note?: string;
}

/** Joins words the way the page reads them: "a", "a and b", "a, b and c". */
function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/**
 * The checked groups in the live shoutout audience, in the order the
 * Shoutouts tab shows them. The broadcaster can always use !so, so the label
 * says so unless everyone is already included.
 */
function shoutoutAudienceLabel(audience: ShoutoutAudience): string {
  if (audience.everyone) return "everyone";
  const groups = [
    audience.mods ? "moderators" : "",
    audience.vips ? "VIPs" : "",
    audience.subscribers ? "subscribers" : "",
    audience.followers ? "followers" : "",
  ].filter(Boolean);
  if (groups.length === 0) return "the broadcaster";
  return joinWords([...groups, "the broadcaster"]);
}

/**
 * The built-in commands, as reference rows grouped by job. The desk does not
 * import the bot package, so the list lives here. Every who-can-use line is
 * the one `builtInCommand` in packages/bot/src/engine.ts enforces; the
 * shoutout audience is the only one of them that is a live setting.
 */
function builtInGroups(audience: ShoutoutAudience): readonly BuiltInGroup[] {
  return [
    {
      title: "Moderation",
      who: "moderators and the broadcaster",
      commands: [
        { name: "!permit", what: "Lets one viewer post links for a short time." },
        { name: "!timeout", what: "Times a viewer out." },
        { name: "!ban", what: "Bans a viewer." },
        { name: "!unban", what: "Lifts a ban." },
      ],
    },
    {
      title: "Shoutouts",
      who: shoutoutAudienceLabel(audience),
      commands: [
        { name: "!so", also: "!shoutout", what: "Shouts out a streamer and plays a clip from their channel." },
      ],
      note: "Set up in the Shoutouts tab.",
    },
    {
      title: "Quotes",
      commands: [
        { name: "!quote", what: "Shows a saved quote. Moderators can add and remove quotes with !quote add and !quote remove." },
      ],
    },
    {
      title: "Info",
      commands: [
        { name: "!commands", also: "!cmds", what: "Lists your custom commands in chat." },
        { name: "!followage", also: "!howlong", what: "Says how long someone has followed the channel." },
        { name: "!accountage", what: "Says how old someone's account is." },
      ],
    },
  ];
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
 * The name the Ask page shows first: the character that answers when a viewer
 * leaves the name off. A profile with no character named yet falls back to its
 * saved id so the row never says just "profile: ".
 */
function askProfileName(view: AskProfileView): string {
  return view.profile.personas[0]?.name.trim() || view.profile.id;
}

/**
 * A whole-seconds input for a millisecond setting. The box keeps the typed text
 * while it has focus; blur or Enter saves, the same commit point the Voice
 * page's form fields use, so a half-typed number never reaches the store.
 */
function SecondsField({
  label,
  testId,
  ms,
  disabled,
  onSave,
}: {
  label: string;
  testId: string;
  ms: number;
  disabled: boolean;
  onSave: (ms: number) => void;
}) {
  const [text, setText] = useState(String(Math.round(ms / 1000)));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(String(Math.round(ms / 1000)));
  }, [ms]);
  return (
    <label>
      {label}
      <input
        data-testid={testId}
        inputMode="numeric"
        value={text}
        disabled={disabled}
        onFocus={() => {
          editing.current = true;
        }}
        onChange={(event) => setText(event.target.value.replace(/[^\d]/g, ""))}
        onBlur={() => {
          editing.current = false;
          onSave(Math.max(0, Math.round(Number(text) || 0)) * 1000);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
}

/**
 * A whole-seconds input over the string an action rule stores. The box keeps the
 * typed text while it has focus; blur or Enter commits, the same point the Voice
 * fields use, so a half-typed number never reaches the store. An empty or
 * non-numeric entry puts the stored value back instead of saving, and a save
 * that fails does the same so the row always shows what the store holds.
 */
function RuleSecondsField({
  label,
  testId,
  value,
  disabled,
  onSave,
}: {
  label: string;
  testId: string;
  value: string;
  disabled: boolean;
  onSave: (seconds: string) => Promise<boolean>;
}) {
  const [text, setText] = useState(value);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(value);
  }, [value]);
  function commit(): void {
    editing.current = false;
    const next = text.trim();
    if (!/^\d+$/.test(next) || next === value) {
      setText(value);
      return;
    }
    void onSave(next).then((ok) => {
      if (!ok) setText(value);
    });
  }
  return (
    <label>
      {label}
      <input
        data-testid={testId}
        inputMode="numeric"
        value={text}
        disabled={disabled}
        onFocus={() => {
          editing.current = true;
        }}
        onChange={(event) => setText(event.target.value.replace(/[^\d]/g, ""))}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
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
  actions = null,
  onActionsChange,
}: {
  enabledIds?: readonly string[];
  /** The section a link names, by its `data-bot-anchor`. The page selects its tab, scrolls to it, and hands it back. */
  anchor?: string | null;
  /** The page put `anchor` in view, or found it is not on the page. The host can let the anchor go. */
  onAnchorHandled?: () => void;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  onOpenEvents?: (pane: EventsPane) => void;
  /** The one actions screen App owns. A second view of it, the way the Moderation tab shares the Safety rail's store. */
  actions?: ActionsScreen | null;
  /** The saved screen, handed back so the owner's single copy of the rules moves with the save. */
  onActionsChange?: (screen: ActionsScreen) => void;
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
  const [commandView, setCommandView] = useState<CommandView>("custom");
  const [commandSearch, setCommandSearch] = useState("");
  const [level, setLevel] = useState("everyone");
  const [cooldown, setCooldown] = useState("5");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"embedded" | "server">("embedded");
  // The moderation panels read the same stores App feeds the Safety rail: one
  // snapshot on mount, then the same event types keep them live. BotView is a
  // second view of the same stores, not a copy — a save here is the same save.
  const [modLog, setModLog] = useState<ModAction[]>([]);
  const [unbanRequests, setUnbanRequests] = useState<UnbanRequest[]>([]);
  const [chatSettings, setChatSettings] = useState<ChatSettingsView | null>(null);
  const [shieldMode, setShieldMode] = useState<ShieldModeView | null>(null);
  const [blockedTerms, setBlockedTerms] = useState<BlockedTerm[]>([]);
  const [auth, setAuth] = useState<AuthState>({ loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false });
  const [deskStatus, setDeskStatus] = useState<ConnectionStatus | null>(null);
  const [feedModLog, setFeedModLog] = useState(true);
  const [shared, setShared] = useState<SharedBlockedWords | null>(null);
  const showKick = enabled.includes("kick");
  const [commandTwitch, setCommandTwitch] = useState(showTwitch || (!showYoutube && !showKick));
  const [commandYoutube, setCommandYoutube] = useState(showYoutube && !showTwitch && !showKick);
  const [commandKick, setCommandKick] = useState(showKick && !showTwitch && !showYoutube);
  const [keywords, setKeywords] = useState("");
  // A new command starts on the engine's default per-user cooldown; 0 turns
  // the per-user limit off.
  const [userCooldown, setUserCooldown] = useState("15");
  const [aliases, setAliases] = useState("");
  const [counter, setCounter] = useState(false);
  const [shoutout, setShoutout] = useState<ShoutoutSettings>(defaultShoutout());
  // The Voice pages' settings, read through their own calls. The Bot page is a
  // second view of the same stores, not a copy: a save here is the same save.
  const [tts, setTts] = useState<TtsPanel | null>(null);
  const [ask, setAsk] = useState<AskScreen | null>(null);
  // A bridge without these calls cannot read the store at all. Saying so in the
  // initial state keeps the effect free of a synchronous state write.
  const [ttsLoadError, setTtsLoadError] = useState(() => (api()?.ttsState ? "" : "The speech settings are not available here."));
  const [askLoadError, setAskLoadError] = useState(() => (api()?.askScreen ? "" : "The Ask settings are not available here."));
  const [voiceBusy, setVoiceBusy] = useState(false);
  // The Custom actions group's saves go through the actions desk, which is a
  // different round trip from the bot's; its own flag keeps the two groups
  // from disabling each other.
  const [actionBusy, setActionBusy] = useState(false);
  const [quoteImport, setQuoteImport] = useState("");
  // The Import / Export tab's own read state. Nothing here is saved until the
  // shared preview's Confirm button runs the apply call.
  const [importToken, setImportToken] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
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
  // The checklist's first two jumps bring the platform rows back into view.
  const statusHeader = useRef<HTMLDivElement>(null);
  // The Variables helper writes into the response at the cursor. A textarea
  // nobody has been in has no cursor to honor, so it appends instead.
  const responseField = useRef<HTMLTextAreaElement | null>(null);
  const responseTouched = useRef(false);
  const pendingCaret = useRef<number | null>(null);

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

  // The Voice commands group reads the speech and Ask stores with the same
  // calls their pages use. Loading is independent of the bot snapshot: if one
  // store fails, only this group says so and the rest of the tab keeps working.
  useEffect(() => {
    let gone = false;
    const bridge = api();
    const loadTts = bridge?.ttsState;
    const loadAsk = bridge?.askScreen;
    if (loadTts) {
      void loadTts().then((panel) => {
        if (!gone) setTts(panel);
      }).catch((err: unknown) => {
        if (!gone) setTtsLoadError(err instanceof Error ? err.message : "The speech settings could not be loaded.");
      });
    }
    if (loadAsk) {
      void loadAsk().then((screen) => {
        if (!gone) setAsk(screen);
      }).catch((err: unknown) => {
        if (!gone) setAskLoadError(err instanceof Error ? err.message : "The Ask settings could not be loaded.");
      });
    }
    return () => {
      gone = true;
    };
  }, []);

  // The moderation panels load from the desk snapshot the same way App fills
  // the Safety rail, then stay current on the same event types App applies.
  // A separate subscription from the bot one keeps the two concerns apart.
  useEffect(() => {
    let gone = false;
    const bridge = api();
    const loadSnapshot = bridge?.getSnapshot;
    if (loadSnapshot) {
      void loadSnapshot().then((snap) => {
        if (gone) return;
        setModLog(snap.modLog ?? []);
        setUnbanRequests(snap.unbanRequests ?? []);
        setChatSettings(snap.chatSettings ?? null);
        setShieldMode(snap.shieldMode ?? null);
        setBlockedTerms(snap.blockedTerms ?? []);
        setAuth(snap.auth ?? { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false });
        setDeskStatus(snap.status ?? null);
        setFeedModLog(snap.settings?.feed?.modLog ?? true);
      }).catch(() => undefined);
    }
    const unsubscribe = bridge?.onEvent((event) => {
      if (gone) return;
      if (event.type === "mod-log") setModLog((current) => [...current, event.action].slice(-300));
      else if (event.type === "mod-log-clear") setModLog([]);
      else if (event.type === "unban-requests") setUnbanRequests(event.requests);
      else if (event.type === "chat-settings") setChatSettings(event.settings);
      else if (event.type === "shield-mode") setShieldMode(event.shield);
      else if (event.type === "blocked-terms") setBlockedTerms(event.terms);
      else if (event.type === "auth") setAuth(event.auth);
      else if (event.type === "status") setDeskStatus(event.status);
    });
    return () => {
      gone = true;
      unsubscribe?.();
    };
  }, []);

  // The shared blocked-words list is loaded and saved the same way the Safety
  // rail does: both are views of the one store, so a save here is a save there.
  useEffect(() => {
    let gone = false;
    const loadBlocked = api()?.blockedWords;
    if (loadBlocked) void loadBlocked().then((next) => {
      if (!gone) setShared(next);
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);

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

  /** Save one !tts field through the Speech page's own call. The panel that comes back is the fresh stored state. */
  async function saveTtsCommand(patch: Partial<Pick<BuiltinTtsSettings, "commandAudience" | "triggerPlatforms" | "cooldownMs" | "userCooldownMs">>): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setVoiceBusy(true);
    setTtsLoadError("");
    try {
      setTts(await bridge.saveTtsSettings(patch));
    } catch (err) {
      setTtsLoadError(err instanceof Error ? err.message : "That speech setting did not save.");
    } finally {
      setVoiceBusy(false);
    }
  }

  /** Save the active Ask profile through the Ask page's own call, whole, the way the character sheet does. */
  async function saveAskProfile(profile: AskProfile): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setVoiceBusy(true);
    setAskLoadError("");
    try {
      setAsk(await bridge.askSave(profile));
    } catch (err) {
      setAskLoadError(err instanceof Error ? err.message : "That Ask setting did not save.");
    } finally {
      setVoiceBusy(false);
    }
  }

  /**
   * Save one rule from the Custom actions group. The full next list goes back
   * the way Alerts & Rewards saves it, so a change here and a change there are
   * the same change. The screen the desk returns is handed to the owner; the
   * props stay the only copy of the rules, so a failed save needs no rollback.
   */
  async function saveActionRule(next: EditorRule): Promise<boolean> {
    const bridge = api();
    const screen = actions;
    if (!bridge || !screen) return false;
    const nextRules = screen.rules.map((rule) => (rule.id === next.id ? next : rule));
    const problems = validateRules(nextRules, { allowPrivateHttp: screen.allowPrivateHttp === true });
    if (problems[0]) {
      setError(problems[0]);
      return false;
    }
    setActionBusy(true);
    setError(null);
    try {
      const saved = await bridge.actionsSave(nextRules);
      onActionsChange?.(saved);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That action command did not save.");
      return false;
    } finally {
      setActionBusy(false);
    }
  }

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

  // A token inserted from the Variables helper leaves the caret just past
  // itself. The selection is set after the controlled value lands, because
  // setting it against the old text would clamp it to the old length.
  useEffect(() => {
    const caret = pendingCaret.current;
    const field = responseField.current;
    if (caret === null || !field) return;
    pendingCaret.current = null;
    field.focus();
    field.setSelectionRange(caret, caret);
  }, [response]);

  /** Put a variable token into the response at the cursor, or at the end when the field has no cursor yet. */
  function insertVariable(token: string): void {
    const field = responseField.current;
    const at = field && responseTouched.current ? field.selectionStart : response.length;
    const to = field && responseTouched.current ? field.selectionEnd : response.length;
    pendingCaret.current = at + token.length;
    setResponse(`${response.slice(0, at)}${token}${response.slice(to)}`);
  }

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

  /** Read a paste or an account into the import preview. Nothing is written. */
  async function readImport(work: () => Promise<ImportPreview>): Promise<void> {
    setImportBusy(true);
    setImportError(null);
    setImportPreview(null);
    try {
      setImportPreview(await work());
    } catch (err) {
      setImportPreview(null);
      setImportError(err instanceof Error ? err.message : "That import could not be read.");
    } finally {
      setImportBusy(false);
    }
  }

  /** A chosen file goes through the same preview call as the paste box. */
  async function readImportFile(file: File | undefined): Promise<void> {
    if (!file) return;
    setImportBusy(true);
    setImportError(null);
    setImportPreview(null);
    try {
      const text = await file.text();
      setImportJsonText(text);
      setImportPreview(await api()!.importPreview(text));
    } catch (err) {
      setImportPreview(null);
      setImportError(err instanceof Error ? err.message : "That file could not be read.");
    } finally {
      setImportBusy(false);
    }
  }

  function resetCommandForm(): void {
    setEditingId("");
    setName("");
    setResponse("");
    setKeywords("");
    setUserCooldown("15");
    setAliases("");
    setCounter(false);
    setLevel("everyone");
    setCooldown("5");
    // A fresh draft has no cursor in it yet, so the Variables helper appends
    // to this one until the response field is focused.
    responseTouched.current = false;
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
    setUserCooldown(String(command.userCooldownSec ?? 15));
    setAliases((command.aliases ?? []).join(", "));
    setCounter(command.counter === true);
    // The command's response is a new draft, not the text the last cursor was in.
    responseTouched.current = false;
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
  // The search box narrows the custom list by name, keyword, or response. An
  // empty box shows every command.
  const searchNeedle = commandSearch.trim().toLowerCase();
  const shownCommands = searchNeedle
    ? state.commands.filter(
        (command) =>
          command.name.toLowerCase().includes(searchNeedle) ||
          (command.keywords ?? []).some((word) => word.toLowerCase().includes(searchNeedle)) ||
          command.response.toLowerCase().includes(searchNeedle),
      )
    : state.commands;
  // The profile the Ask page treats as the one !ask runs: the profile whose
  // command is ask, or the first saved profile if that command was renamed.
  const activeAsk: AskProfileView | undefined =
    ask?.profiles.find((row) => row.profile.command === "ask") ?? ask?.profiles[0];

  // The moderation panels' capability flags, computed the same way App builds
  // the Safety rail's props: each manage flag gated on Twitch being on.
  const modCanManageUnban = showTwitch && canManageUnbanRequests(auth.scopes);
  const modCanManageSettings = showTwitch && canManageChatSettings(auth.scopes);
  const modCanManageShield = showTwitch && canManageShieldMode(auth.scopes);
  const modCanManageBlockedTerms = showTwitch && canManageBlockedTerms(auth.scopes);
  const modTwitchMissingReadScopes = showTwitch && twitchLoginMissesReadScopes(auth);
  const modYoutubeConnected = showYoutube && (deskStatus ? youtubeModLogConnected(deskStatus.youtube.state) : false);
  // The level the three rules currently match. It is recomputed from the
  // snapshot, so a preset click and a manual filter edit both move the
  // highlight without a second piece of state to keep in step.
  const protectionPreset = protectionPresetOf(state.filters);

  // The actions that answer a chat command, in the screen's own order. A rule
  // qualifies when it has the chat-command kind and a command word typed, the
  // same test the actions engine uses. A missing screen or one the desk refused
  // leaves the list empty, so this sub-view renders exactly as it did before
  // the group existed.
  const actionCommands =
    actions && !actions.refused
      ? actions.rules.filter((rule) => rule.kinds.includes("chat.command") && rule.command.trim() !== "")
      : [];

  // The first-run checklist is derived from state the page already shows, and
  // is recomputed on every render — no new state, no effects, no persistence.
  // A platform counts as connected the same way the status header's rows do:
  // `section.connected`. `moderator` is boolean | null, where null means
  // "cannot tell" (YouTube and Kick always; Twitch without the read scope).
  // Cannot-tell counts as done so a YouTube-only streamer is not nagged
  // forever, but a definite "not a moderator" keeps the step open.
  const connectedSections = state.platforms.filter((section) => section.connected);
  const setupHasConnection = connectedSections.length > 0;
  const setupIsModerator =
    setupHasConnection &&
    !connectedSections.some((section) => section.moderator === false) &&
    (connectedSections.some((section) => section.moderator === true) ||
      connectedSections.every((section) => section.moderator === null));
  const setupPresetDecided = state.filters.presetDecided === true;
  const setupTriedCommand = state.commands.some((command) => command.count > 0);
  const setupComplete = setupHasConnection && setupIsModerator && setupPresetDecided && setupTriedCommand;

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
      <div className="bot-platforms" data-testid="bot-status-header" ref={statusHeader}>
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
        {setupComplete ? null : (
          <section className="bot-card" data-testid="bot-setup-checklist">
            <h3>Set up your bot</h3>
            <p className="form-note">Four quick steps and the bot is ready for your stream.</p>
            <ol className="bot-setup-steps">
              {setupHasConnection ? (
                <li className="bot-setup-step is-done" data-testid="bot-setup-step-connect" data-done="true">
                  ✓ Connect the bot
                </li>
              ) : (
                <li className="bot-setup-step">
                  <button type="button" data-testid="bot-setup-step-connect" data-done="false" onClick={() => statusHeader.current?.scrollIntoView({ block: "start" })}>
                    Connect the bot
                  </button>
                </li>
              )}
              {setupIsModerator ? (
                <li className="bot-setup-step is-done" data-testid="bot-setup-step-moderator" data-done="true">
                  ✓ Make the bot a moderator
                </li>
              ) : (
                <li className="bot-setup-step">
                  <button type="button" data-testid="bot-setup-step-moderator" data-done="false" onClick={() => statusHeader.current?.scrollIntoView({ block: "start" })}>
                    Make the bot a moderator
                  </button>
                </li>
              )}
              {setupPresetDecided ? (
                <li className="bot-setup-step is-done" data-testid="bot-setup-step-protection" data-done="true">
                  ✓ Pick a protection level
                </li>
              ) : (
                <li className="bot-setup-step">
                  <button type="button" data-testid="bot-setup-step-protection" data-done="false" onClick={() => setTab("moderation")}>
                    Pick a protection level
                  </button>
                </li>
              )}
              {setupTriedCommand ? (
                <li className="bot-setup-step is-done" data-testid="bot-setup-step-try" data-done="true">
                  ✓ Try a command
                </li>
              ) : (
                <li className="bot-setup-step">
                  <button type="button" data-testid="bot-setup-step-try" data-done="false" onClick={() => setCommandView("custom")}>
                    Try a command
                  </button>
                </li>
              )}
            </ol>
          </section>
        )}
        <section className="bot-card" data-testid="bot-commands">
        <h3 title="Your commands, the built-in commands, chat hooks, and the quote library.">Commands</h3>
        <SubNav
          label="Command lists"
          className="bot-sub"
          testId="bot-command-views"
          items={COMMAND_VIEWS}
          value={commandView}
          itemTestId={(id) => `bot-command-view-${id}`}
          onChange={setCommandView}
        />
        {commandView === "default" ? (
        <div className="bot-builtin" data-testid="bot-builtin-commands">
          {/*
            The real controls come first — Voice commands, then the custom
            actions that answer a chat command — because the groups below them
            are reference rows. Every control up here writes the store its own
            page writes, so the two views can never disagree about a saved
            value.
          */}
          <section className="bot-builtin-group bot-voice-commands" data-testid="bot-voice-commands">
            <h4>Voice commands</h4>
            <p className="form-note">These settings are shared with the Voice page. Changing one here changes it there too.</p>
            <section className="bot-config-row" data-testid="bot-config-tts">
              <h5><strong>!tts</strong></h5>
              <p className="form-note">Lets viewers have a chat line read aloud.</p>
              {!tts ? (
                ttsLoadError ? <p className="form-error" data-testid="bot-config-tts-error">{ttsLoadError}</p> : <p className="form-note">Loading the speech settings…</p>
              ) : (
                <>
                  {ttsLoadError ? <p className="form-error" data-testid="bot-config-tts-error">{ttsLoadError}</p> : null}
                  <label>
                    Who can use it
                    <select
                      data-testid="bot-tts-audience"
                      disabled={voiceBusy}
                      value={tts.builtin.commandAudience}
                      onChange={(event) => {
                        const commandAudience = event.target.value === "subs" || event.target.value === "vips" || event.target.value === "mods" ? event.target.value : "everyone";
                        void saveTtsCommand({ commandAudience });
                      }}
                    >
                      <option value="everyone">Everyone</option>
                      <option value="subs">Subscribers</option>
                      <option value="vips">VIPs</option>
                      <option value="mods">Moderators</option>
                    </select>
                  </label>
                  <div>
                    <p className="form-note">Platforms</p>
                    <div className="custom-offset">
                      {(["twitch", "youtube", "kick"] as const).map((id) => (
                        <CheckRow
                          key={id}
                          testId={`bot-tts-platform-${id}`}
                          checked={tts.builtin.triggerPlatforms.command[id]}
                          disabled={voiceBusy}
                          onChange={(on) => void saveTtsCommand({
                            triggerPlatforms: {
                              ...tts.builtin.triggerPlatforms,
                              command: { ...tts.builtin.triggerPlatforms.command, [id]: on },
                            },
                          })}
                        >
                          {id === "twitch" ? "Twitch" : id === "youtube" ? "YouTube" : "Kick"}
                        </CheckRow>
                      ))}
                    </div>
                    <p className="form-note">All three off turns !tts off.</p>
                  </div>
                  <div className="custom-offset">
                    <SecondsField
                      label="Cooldown between spoken lines (seconds)"
                      testId="bot-tts-cooldown"
                      ms={tts.builtin.cooldownMs}
                      disabled={voiceBusy}
                      onSave={(ms) => void saveTtsCommand({ cooldownMs: ms })}
                    />
                    <SecondsField
                      label="Per-person cooldown between spoken lines (seconds)"
                      testId="bot-tts-user-cooldown"
                      ms={tts.builtin.userCooldownMs}
                      disabled={voiceBusy}
                      onSave={(ms) => void saveTtsCommand({ userCooldownMs: ms })}
                    />
                  </div>
                  <p className="form-note">These pauses apply to every spoken line, not only !tts. 0 turns the matching pause off.</p>
                </>
              )}
            </section>
            <section className="bot-config-row" data-testid="bot-config-ask">
              <h5><strong>!ask</strong></h5>
              {!ask ? (
                askLoadError ? <p className="form-error" data-testid="bot-config-ask-error">{askLoadError}</p> : <p className="form-note">Loading the Ask settings…</p>
              ) : ask.message ? (
                <p className="form-error" data-testid="bot-config-ask-error">{ask.message}</p>
              ) : !activeAsk ? (
                <p className="form-note" data-testid="bot-config-ask-empty">Ask is not set up yet — set it up on the Voice page.</p>
              ) : (
                <>
                  {askLoadError ? <p className="form-error" data-testid="bot-config-ask-error">{askLoadError}</p> : null}
                  <p className="form-note" data-testid="bot-ask-profile">Ask — profile: {askProfileName(activeAsk)}</p>
                  <CheckRow
                    testId="bot-ask-enabled"
                    checked={activeAsk.profile.enabled}
                    disabled={voiceBusy}
                    onChange={(enabled) => void saveAskProfile({ ...activeAsk.profile, enabled })}
                  >
                    Enabled
                  </CheckRow>
                  <label>
                    Who can use it
                    <select
                      data-testid="bot-ask-audience"
                      disabled={voiceBusy}
                      value={activeAsk.profile.audience}
                      onChange={(event) => {
                        const audience = event.target.value === "subs" || event.target.value === "mods" ? event.target.value : "everyone";
                        void saveAskProfile({ ...activeAsk.profile, audience });
                      }}
                    >
                      <option value="everyone">Everyone</option>
                      <option value="subs">Subscribers</option>
                      <option value="mods">Moderators</option>
                    </select>
                  </label>
                  <SecondsField
                    label="Cooldown (seconds)"
                    testId="bot-ask-cooldown"
                    ms={activeAsk.profile.cooldownMs}
                    disabled={voiceBusy}
                    onSave={(ms) => void saveAskProfile({ ...activeAsk.profile, cooldownMs: ms })}
                  />
                  <p className="form-note">Character editing and persona setup stay on the Voice page.</p>
                </>
              )}
            </section>
          </section>
          {actionCommands.length > 0 ? (
            <section className="bot-builtin-group" data-testid="bot-action-commands">
              <h4>Custom actions</h4>
              <p className="form-note">These are the actions set up in Alerts & Rewards. Turning a command off or changing its cooldowns here changes it there too.</p>
              {actionCommands.map((rule) => (
                <section className="bot-config-row" key={rule.id} data-testid={`bot-action-command-${rule.id}`}>
                  <h5><strong>!{rule.command.trim()}</strong> {rule.name}</h5>
                  <CheckRow
                    testId={`bot-action-enabled-${rule.id}`}
                    checked={rule.enabled}
                    disabled={actionBusy}
                    onChange={(enabled) => void saveActionRule({ ...rule, enabled })}
                  >
                    Enabled
                  </CheckRow>
                  <div className="custom-offset">
                    <RuleSecondsField
                      label="Cooldown (seconds)"
                      testId={`bot-action-cooldown-${rule.id}`}
                      value={rule.cooldownSeconds}
                      disabled={actionBusy}
                      onSave={(cooldownSeconds) => saveActionRule({ ...rule, cooldownSeconds })}
                    />
                    <RuleSecondsField
                      label="Per-user cooldown (seconds)"
                      testId={`bot-action-user-cooldown-${rule.id}`}
                      value={rule.userCooldownSeconds}
                      disabled={actionBusy}
                      onSave={(userCooldownSeconds) => saveActionRule({ ...rule, userCooldownSeconds })}
                    />
                  </div>
                </section>
              ))}
            </section>
          ) : null}
          {builtInGroups(state.shoutout.audience).map((group) => (
            <section className="bot-builtin-group" key={group.title}>
              <h4>{group.title}</h4>
              {group.who ? <p className="form-note">Who can use it: {group.who}</p> : null}
              <ul className="bot-builtin-list">
                {group.commands.map((row) => (
                  <li key={row.name}>
                    <strong>{row.name}</strong>
                    {row.also ? <span className="bot-builtin-also"> (also {row.also})</span> : null}
                    <span className="bot-builtin-what"> — {row.what}</span>
                  </li>
                ))}
              </ul>
              {group.note ? <p className="form-note">{group.note}</p> : null}
            </section>
          ))}
        </div>
        ) : commandView === "quotes" ? (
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
        ) : (
        <>
        <input
          type="search"
          data-testid="bot-command-search"
          placeholder="Search commands"
          aria-label="Search commands"
          value={commandSearch}
          onChange={(event) => setCommandSearch(event.target.value)}
        />
        <ul className="tts-list">
          {state.commands.length === 0 ? <li>No commands yet.</li> : null}
          {shownCommands.length === 0 && state.commands.length > 0 ? <li className="form-note">No commands match.</li> : null}
          {shownCommands.map((command) => (
            <li key={command.id} data-testid={`bot-command-row-${command.name}`} className={command.enabled ? undefined : "bot-cmd-off"}>
              <div className="bot-cmd-row">
                <label className="bot-cmd-toggle">
                  <input
                    type="checkbox"
                    checked={command.enabled}
                    disabled={busy}
                    aria-label={`Enable !${command.name}`}
                    data-testid={`bot-command-enable-${command.name}`}
                    onChange={(event) => void run(() => api()!.botSaveCommand({ ...command, enabled: event.target.checked }))}
                  />
                </label>
                <div className="bot-cmd-body">
                  <p className="tts-line bot-cmd-line">
                    <strong>!{command.name}</strong>
                    <span className="bot-cmd-preview" title={command.response}>{command.response}</span>
                  </p>
                  <p className="tts-line bot-cmd-meta">
                    <span>
                      {[
                        commandAudienceLabel(command.level),
                        platformLabel(command.platforms),
                        command.counter === true ? `${command.count} count` : `${command.count} uses`,
                        `${command.cooldownSec}s`,
                        ...(command.userCooldownSec > 0 ? [`${command.userCooldownSec}s per user`] : []),
                      ].join(" · ")}
                    </span>
                  </p>
                  <div className="form-actions">
                    <button type="button" className="ghost" disabled={busy} onClick={() => editCommand(command)}>
                      Edit
                    </button>
                    <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.botDeleteCommand(command.id))}>
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>
        <button type="button" className="primary" data-testid="add-command" disabled={busy || adding} onClick={() => setAdding(true)}>
          Add command
        </button>
        {adding ? (
        <>
        <label>
          Name
          <input data-testid="bot-command-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="name" />
        </label>
        <label>
          Response
          <textarea
            data-testid="bot-command-response"
            ref={responseField}
            value={response}
            onChange={(event) => setResponse(event.target.value)}
            onFocus={() => { responseTouched.current = true; }}
            placeholder="Hello {user}"
          />
        </label>
        <label className="bot-counter-toggle">
          <input
            type="checkbox"
            data-testid="bot-command-counter"
            checked={counter}
            disabled={busy}
            onChange={(event) => setCounter(event.target.checked)}
          />
          Counter
        </label>
        <p className="form-note">The reply shows a number. Viewers type the command to see it; moderators change it with +, -, or = 5 after the command name.</p>
        <section className="bot-variables" data-testid="bot-variables">
          <h4>Variables</h4>
          <p className="form-note">Click a variable to put it in the response at the cursor.</p>
          <ul className="bot-variable-list">
            {COMMAND_VARIABLES.map((variable) => (
              <li className="bot-variable-row" key={variable.token}>
                <button
                  type="button"
                  className="bot-variable-token"
                  data-testid={`bot-variable-${variable.token}`}
                  onClick={() => insertVariable(variable.token)}
                >
                  {variable.token}
                </button>
                <span className="bot-variable-what">{variable.what}</span>
              </li>
            ))}
          </ul>
        </section>
        <PlatformChecks enabledIds={enabled} target={targetFromChecks(commandTwitch, commandYoutube, commandKick)} disabled={busy} onChange={(platforms) => { const next = checksFromTarget(platforms); setCommandTwitch(next.twitch); setCommandYoutube(next.youtube); setCommandKick(next.kick); }} />
        {/* The form's basic part is the name, the response, and where it runs.
            Everything a command rarely changes sits in one Advanced expander. */}
        <details className="more-disclosure" data-testid="bot-command-advanced">
          <summary>Advanced</summary>
          <div className="bot-advanced-fields">
            <label>
              Who can use it
              <select data-testid="bot-command-level" value={level} onChange={(event) => setLevel(event.target.value)}>
                <option value="everyone">Everyone</option>
                <option value="regular">Regulars</option>
                <option value="sub">Subscriber</option>
                <option value="vip">VIP</option>
                <option value="mod">Moderator</option>
                <option value="broadcaster">Broadcaster</option>
              </select>
            </label>
            <label>
              Cooldown seconds
              <input data-testid="bot-command-cooldown" value={cooldown} onChange={(event) => setCooldown(event.target.value)} />
            </label>
            <label>
              Per-user cooldown seconds
              <input data-testid="bot-command-user-cooldown" value={userCooldown} onChange={(event) => setUserCooldown(event.target.value)} />
            </label>
            <p className="form-note">0 means no per-user limit.</p>
            <label>
              Aliases
              <input data-testid="bot-command-aliases" value={aliases} onChange={(event) => setAliases(event.target.value)} placeholder="Other names that run this command" />
            </label>
            <p className="form-note">Other names that run this command, without the !.</p>
            <label>
              Keywords
              <input data-testid="bot-command-keywords" value={keywords} onChange={(event) => setKeywords(event.target.value)} placeholder="Optional words that also run this" />
            </label>
            <p className="form-note">A keyword fires when that word or phrase appears in a normal message. The cooldown stops it repeating.</p>
          </div>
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
                  keywords: splitList(keywords),
                  aliases: splitList(aliases),
                  cooldownSec: Number(cooldown) || 0,
                  userCooldownSec: Number(userCooldown) || 0,
                  counter,
                  enabled: existing ? existing.enabled : true,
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
        </>
        )}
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
        <p className="form-note" data-testid="bot-moderation-shared-note">These are the same settings as Chat → Safety.</p>
        <section className="bot-card" data-testid="bot-protection">
          <h3 title="Sets the link, caps, and symbol rules together; every filter stays editable below.">Protection level</h3>
          <nav className="bot-sub" aria-label="Protection level" data-testid="bot-protection-preset">
            {PROTECTION_LEVELS.map((level) => (
              <button
                key={level.id}
                type="button"
                data-testid={`bot-protection-preset-${level.id}`}
                className={protectionPreset === level.id ? "text-button on" : "text-button"}
                aria-current={protectionPreset === level.id ? "page" : undefined}
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    api()!.botSaveFilters({ ...protectionPatch(level.id, state.filters), presetDecided: true }),
                  )
                }
              >
                {level.label}
              </button>
            ))}
            {/* Custom is a derived state, never a choice: it shows where the
                rules landed and stays disabled so the row keeps its shape. */}
            <button
              type="button"
              data-testid="bot-protection-preset-custom"
              className={protectionPreset === "custom" ? "text-button on" : "text-button"}
              aria-current={protectionPreset === "custom" ? "page" : undefined}
              disabled
            >
              Custom
            </button>
          </nav>
          <p className="form-note" data-testid="bot-protection-recommended">Standard is recommended for most streams.</p>
        </section>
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
          regulars={state.regulars}
          hideActivity
        />
        {showTwitch ? <ShieldModePanel shield={shieldMode} canManage={modCanManageShield} /> : null}
        {showTwitch ? <ChatSettingsPanel settings={chatSettings} canManage={modCanManageSettings} /> : null}
        {showTwitch ? <BlockedTermsPanel terms={blockedTerms} canManage={modCanManageBlockedTerms} /> : null}
        {showTwitch ? <UnbanQueuePanel requests={unbanRequests} canResolve={modCanManageUnban} /> : null}
        <BotLogView
          botLog={state.log}
          changes={state.changes}
          actions={modLog}
          modLogEnabled={feedModLog}
          enabledIds={enabled}
          twitchMissingReadScopes={modTwitchMissingReadScopes}
          youtubeConnected={modYoutubeConnected}
        />
      </div>

      <div className="bot-tab-panel" data-testid="bot-tab-panel-import-export" hidden={activeTab !== "import-export"}>
        <p className="form-note" data-testid="bot-tab-purpose-import-export">{BOT_TAB_PURPOSE["import-export"]}</p>
        <section className="bot-card" data-testid="bot-import-card">
          <h3 title="Bring commands, timers, and settings from another bot, or read a JSON export.">Import</h3>
          <p className="count">Nothing is saved until you confirm.</p>
          <div className="bot-import-source" data-testid="bot-import-source-nightbot">
            <h4>Nightbot</h4>
            <p className="count">Commands, timers, regulars, and spam protection.</p>
          </div>
          <div className="bot-import-source" data-testid="bot-import-source-streamelements">
            <h4>StreamElements</h4>
            <p className="count">Commands, timers, and spam protection.</p>
          </div>
          <label>
            One-time token
            <input
              type="password"
              value={importToken}
              autoComplete="off"
              spellCheck={false}
              data-testid="bot-import-token"
              onChange={(event) => setImportToken(event.target.value)}
            />
          </label>
          <p className="form-note">
            Used once to read commands, timers, regulars, and spam protection. It is not saved and is not shown again. Stream Cleric only reads — it never posts, edits, or deletes anything in Nightbot or StreamElements. Nightbot does not offer a read-only permission, so its token can do more than Stream Cleric uses.
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="ghost"
              data-testid="bot-import-read-account"
              disabled={importBusy || !importToken.trim()}
              onClick={() => {
                const secret = importToken;
                setImportToken("");
                void readImport(() => api()!.importAccount(secret));
              }}
            >
              Read from account
            </button>
          </div>
          <div className="bot-import-source" data-testid="bot-import-source-json">
            <h4>JSON file</h4>
            <p className="count">Everything the file holds: commands, timers, spam protection, regulars, and quotes.</p>
            <label>
              JSON file
              <input
                type="file"
                accept=".json"
                data-testid="bot-import-file"
                disabled={importBusy}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  void readImportFile(file);
                }}
              />
            </label>
            <label>
              Or paste JSON
              <textarea
                value={importJsonText}
                spellCheck={false}
                data-testid="bot-import-json"
                onChange={(event) => setImportJsonText(event.target.value)}
                placeholder='{"commands":[{"name":"so","response":"Go see {user}"}]}'
              />
            </label>
            <div className="form-actions">
              <button
                type="button"
                className="ghost"
                data-testid="bot-import-preview-json"
                disabled={importBusy || !importJsonText.trim()}
                onClick={() => {
                  const text = importJsonText;
                  void readImport(() => api()!.importPreview(text));
                }}
              >
                Preview JSON
              </button>
            </div>
          </div>
          {importError ? <p className="form-error" data-testid="bot-import-error">{importError}</p> : null}
          {importPreview ? (
            <ImportPreviewPanel
              preview={importPreview}
              onApplied={() => {
                setImportJsonText("");
              }}
            />
          ) : null}
        </section>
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
        <section className="bot-card" data-testid="bot-export-card">
          <h3 title="Download a portable copy of the bot's commands, timers, spam protection, regulars, and quotes.">Export</h3>
          <div className="tts-actions">
            <button
              type="button"
              className="ghost"
              data-testid="bot-download-export-json"
              disabled={busy}
              onClick={() => {
                void api()?.botExportCanonical().then((result) => {
                  const blob = new Blob([result.json], { type: "application/json" });
                  const link = document.createElement("a");
                  link.href = URL.createObjectURL(blob);
                  link.download = "stream-cleric-bot-export.json";
                  link.click();
                });
              }}
            >
              Download export (JSON)
            </button>
            <button
              type="button"
              className="ghost"
              data-testid="bot-download-summary"
              disabled={busy}
              onClick={() => {
                void api()?.botExportCanonical().then((result) => {
                  const blob = new Blob([result.summary], { type: "text/markdown" });
                  const link = document.createElement("a");
                  link.href = URL.createObjectURL(blob);
                  link.download = "stream-cleric-bot-summary.md";
                  link.click();
                });
              }}
            >
              Download summary
            </button>
          </div>
          <p className="form-note">
            The export carries commands, timers, spam protection, regulars, and quotes — no passwords or tokens. <strong>Yours. Take it anywhere.</strong>
          </p>
        </section>
      </div>
    </section>
  );
}
