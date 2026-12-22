import { api } from "../api";
import { useEffect, useRef, useState } from "react";
import type { BotSnapshot } from "../../shared/api";
import { defaultShoutout } from "../../shared/bot-model";
import type { SharedBlockedWords } from "../../shared/blocked-words";
import type { BlockedTerm } from "../../shared/blocked-terms";
import type { ChatSettingsView, ShieldModeView } from "../../shared/chat-settings";
import { visiblePlatforms } from "../../shared/platform/selection";
import type { UnbanRequest } from "../../shared/unban-requests";
import type { ModAction } from "../../shared/types";
import { BlockedTermsPanel } from "./BlockedTermsPanel";
import { BotLibrary } from "./bot-library";
import { IDLE_BOT } from "./BotView";
import { ChatSettingsPanel } from "./ChatSettingsPanel";
import { ModLogPanel } from "./ModLogPanel";
import { ShieldModePanel } from "./ShieldModePanel";
import { UnbanQueuePanel } from "./UnbanQueuePanel";

/** The rail's sections, by the id each one carries (`safety-<section>`). A jump names one. */
export type SafetySection = "shield" | "unban" | "mod-log" | "filters";

/**
 * The Chat view's Safety rail: every moderation control beside the feed the
 * streamer is watching during an incident. These are the panels the Bot
 * panel's Moderation pane used to hold, unchanged; where they sit is all that
 * moved.
 *
 * Shield mode stays pinned under the title, so it is in reach without
 * scrolling. Below it, in order: the unban request queue, the live mod log,
 * and the rules group (Twitch chat settings, Twitch blocked terms, and the
 * shared blocked-words and filters editor). Shield mode, chat settings,
 * blocked terms, and the unban queue are Twitch's; the mod log and the
 * filters editor show whatever platforms are on.
 *
 * The filters editor edits the shared blocked-words list. This rail is the
 * one place that does: it loads the bot snapshot and the shared list the way
 * the Bot panel did when it held the editor.
 */
export function SafetyRail({
  enabledIds,
  modLog,
  unbanQueue,
  modSettings,
  blockedTerms,
  initialShared = null,
  focus = null,
  onFocusHandled,
}: {
  enabledIds?: readonly string[];
  modLog: {
    actions: ModAction[];
    enabled: boolean;
    enabledIds?: readonly string[];
    twitchMissingReadScopes: boolean;
    youtubeConnected: boolean;
  };
  unbanQueue: {
    requests: UnbanRequest[];
    canResolve: boolean;
  };
  modSettings: {
    settings: ChatSettingsView | null;
    shield: ShieldModeView | null;
    canManageSettings: boolean;
    canManageShield: boolean;
  };
  blockedTerms: {
    terms: BlockedTerm[];
    canManage: boolean;
  };
  /** Skips the first shared-list load in tests. */
  initialShared?: SharedBlockedWords | null;
  /** The section a jump named, until `onFocusHandled` clears it. */
  focus?: SafetySection | null;
  onFocusHandled?: () => void;
}) {
  const enabled = enabledIds ?? visiblePlatforms().map((entry) => entry.id);
  const showTwitch = enabled.includes("twitch");
  const root = useRef<HTMLElement>(null);
  const [state, setState] = useState<BotSnapshot>(IDLE_BOT);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shared, setShared] = useState<SharedBlockedWords | null>(initialShared);
  const botToken = useRef(0);

  async function refresh(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    const bot = botToken.current;
    const next = await bridge.botState();
    if (bot === botToken.current) setState(next);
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
        setState(event.snapshot);
      }
    });
    const loadBlocked = api()?.blockedWords;
    if (loadBlocked) void loadBlocked().then((next) => {
      if (!stop) setShared(next);
    }).catch(() => undefined);
    void api()?.botLink().then((link) => {
      if (stop) return;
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

  // A jump to one of the rail's sections (a blocked-words link from Speech or
  // Ask, the dashboard's mod attention panel) puts that section in view and
  // moves the keyboard to it, then hands the section back.
  useEffect(() => {
    if (!focus) return;
    const section = root.current?.querySelector<HTMLElement>(`#safety-${focus}`);
    if (section) {
      section.scrollIntoView?.({ block: "start" });
      section.focus({ preventScroll: true });
    }
    // A section Twitch gating leaves out has nothing to focus. The jump still
    // counts as handled, so the next one fires again.
    onFocusHandled?.();
  }, [focus, onFocusHandled]);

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

  return (
    <aside className="safety-rail" data-testid="safety-rail" aria-label="Safety" ref={root}>
      <header className="safety-head">
        <h2 className="safety-title">Safety</h2>
      </header>
      {showTwitch ? (
        <section className="safety-section safety-pinned" id="safety-shield" tabIndex={-1}>
          <ShieldModePanel shield={modSettings.shield} canManage={modSettings.canManageShield} />
        </section>
      ) : null}
      <div className="safety-body">
        {showTwitch ? (
          <section className="safety-section" id="safety-unban" tabIndex={-1}>
            <UnbanQueuePanel requests={unbanQueue.requests} canResolve={unbanQueue.canResolve} />
          </section>
        ) : null}
        <section className="safety-section" id="safety-mod-log" tabIndex={-1}>
          <ModLogPanel
            actions={modLog.actions}
            enabled={modLog.enabled}
            enabledIds={modLog.enabledIds ?? enabled}
            twitchMissingReadScopes={modLog.twitchMissingReadScopes}
            youtubeConnected={modLog.youtubeConnected}
          />
        </section>
        <section className="safety-rules" aria-labelledby="safety-rules-title">
          <h3 className="safety-rules-title" id="safety-rules-title">Moderation rules</h3>
          {showTwitch ? (
            <div className="safety-section">
              <ChatSettingsPanel settings={modSettings.settings} canManage={modSettings.canManageSettings} />
            </div>
          ) : null}
          {showTwitch ? (
            <div className="safety-section">
              <BlockedTermsPanel terms={blockedTerms.terms} canManage={blockedTerms.canManage} />
            </div>
          ) : null}
          <section className="safety-section safety-filters" id="safety-filters" tabIndex={-1}>
            {error ? <p className="form-error" role="alert">{error}</p> : null}
            <BotLibrary
              part="moderation"
              state={state}
              busy={busy}
              run={run}
              setError={setError}
              // The quote and shoutout editors' state, which BotLibrary takes for every part. The filters part never reads it.
              shoutout={defaultShoutout()}
              setShoutout={() => undefined}
              quoteImport=""
              setQuoteImport={() => undefined}
              blockedWords={state.filters.blacklist}
              filtersReady={state.status !== "Starting the bot…"}
              enabledIds={enabled}
              shared={shared}
              onShared={(next) => void saveShared({ ...next, migrated: true })}
            />
          </section>
        </section>
      </div>
    </aside>
  );
}
