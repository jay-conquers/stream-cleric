import { api } from "../api";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { BotSnapshot } from "../../shared/api";
import type { ShoutoutSettings } from "../../shared/bot-model";
import { SYNTHETIC_TAG_PREFIX } from "../../shared/bot-invoke";
import { defaultShoutoutClips, type ClipChoice, type ClipPlayerPreference, type ShoutoutClipSettings } from "../../shared/shoutout-play";
import { CheckRow } from "./CheckRow";
import { OverlayJump, type OverlayFocus } from "./OverlayJump";
import { ShoutoutVolumeControl } from "./ShoutoutVolumeControl";
import { visiblePlatforms } from "../../shared/platform/selection";
import { PlatformChecks, TimerEditor } from "./bot-editors";

type FilterAction = "delete" | "timeout" | "ban";

export type BlockedWord = { word: string; action: FilterAction; timeoutSec: number };

type WordDraft = BlockedWord & { override: boolean };

/** The shared action is only the default. Words that already differ stay marked as their own. */
export function draftFromBlacklist(list: readonly BlockedWord[]): { rules: WordDraft[]; action: FilterAction; timeoutSec: number } {
  if (list.length === 0) return { rules: [], action: "delete", timeoutSec: 60 };
  const counts = new Map<string, { n: number; action: FilterAction; timeoutSec: number }>();
  for (const item of list) {
    const key = `${item.action}\0${item.timeoutSec}`;
    const row = counts.get(key) ?? { n: 0, action: item.action, timeoutSec: item.timeoutSec };
    row.n += 1;
    counts.set(key, row);
  }
  let best = { n: 0, action: list[0].action, timeoutSec: list[0].timeoutSec };
  for (const row of counts.values()) if (row.n > best.n) best = row;
  return {
    action: best.action,
    timeoutSec: best.timeoutSec,
    rules: list.map((item) => ({
      word: item.word,
      action: item.action,
      timeoutSec: item.timeoutSec,
      override: item.action !== best.action || item.timeoutSec !== best.timeoutSec,
    })),
  };
}

export function compileBlockedWords(rules: readonly WordDraft[], action: FilterAction, timeoutSec: number): BlockedWord[] {
  return rules.map((rule) =>
    rule.override
      ? { word: rule.word, action: rule.action, timeoutSec: rule.timeoutSec }
      : { word: rule.word, action, timeoutSec },
  );
}

function reconcileWords(text: string, prev: readonly WordDraft[], action: FilterAction, timeoutSec: number): WordDraft[] {
  const pool = prev.map((rule) => ({ ...rule, used: false }));
  return text
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((word) => {
      const match = pool.find((rule) => !rule.used && rule.word === word);
      if (!match) return { word, action, timeoutSec, override: false };
      match.used = true;
      return { word: match.word, action: match.action, timeoutSec: match.timeoutSec, override: match.override };
    });
}

export function BlockedWords({
  blacklist,
  ready,
  busy,
  onSave,
  features,
  onFeatures,
}: {
  blacklist: readonly BlockedWord[];
  ready: boolean;
  busy: boolean;
  onSave: (blacklist: BlockedWord[]) => void;
  /** Which features use this one list. Omitted on the older editor. */
  features?: { bot: boolean; speech: boolean; ask: boolean };
  onFeatures?: (features: { bot: boolean; speech: boolean; ask: boolean }) => void;
}) {
  const seeded = useRef(false);
  const [text, setText] = useState("");
  const [rules, setRules] = useState<WordDraft[]>([]);
  const [action, setAction] = useState<FilterAction>("delete");
  const [timeoutSec, setTimeoutSec] = useState("60");

  useEffect(() => {
    if (!ready || seeded.current) return;
    seeded.current = true;
    const draft = draftFromBlacklist(blacklist);
    setRules(draft.rules);
    setText(draft.rules.map((rule) => rule.word).join("\n"));
    setAction(draft.action);
    setTimeoutSec(String(draft.timeoutSec));
  }, [ready, blacklist]);

  const fallbackTimeout = Number(timeoutSec) || 60;

  function editRule(index: number, patch: Partial<BlockedWord>): void {
    setRules((current) =>
      current.map((rule, i) => {
        if (i !== index) return rule;
        const shown = rule.override ? rule : { ...rule, action, timeoutSec: fallbackTimeout };
        return { ...shown, ...patch, override: true };
      }),
    );
  }

  return (
    <>
      {features && onFeatures ? (
        <>
          <p className="form-note">One list. Each switch chooses who uses it. A word keeps the action it already had.</p>
          <CheckRow id="blocked-toggle-bot" checked={features.bot} disabled={busy} onChange={(bot) => onFeatures({ ...features, bot })}>
            Bot chat filters
          </CheckRow>
          <CheckRow id="blocked-toggle-speech" checked={features.speech} disabled={busy} onChange={(speech) => onFeatures({ ...features, speech })}>
            Speech skips lines containing these words
          </CheckRow>
          <CheckRow id="blocked-toggle-ask" checked={features.ask} disabled={busy} onChange={(ask) => onFeatures({ ...features, ask })}>
            Ask filters
          </CheckRow>
        </>
      ) : null}
      <p className="form-note">This list is enforced here. It is not Twitch's blocked terms. Speech and Ask can use it too.</p>
      <label className="stacked-field">
        Words this app blocks
        <textarea
          value={text}
          placeholder="One word per line"
          onChange={(event) => {
            const value = event.target.value;
            setText(value);
            setRules(reconcileWords(value, rules, action, fallbackTimeout));
          }}
        />
      </label>
      <label>
        What happens
        <select value={action} onChange={(event) => setAction(event.target.value as FilterAction)}>
          <option value="delete">Delete the message</option>
          <option value="timeout">Timeout</option>
          <option value="ban">Ban</option>
        </select>
      </label>
      <label>
        Timeout (seconds)
        <input value={timeoutSec} onChange={(event) => setTimeoutSec(event.target.value)} inputMode="numeric" />
      </label>
      <p className="form-note">New words use this. A word with its own action keeps that action.</p>
      <details className="more-disclosure">
        <summary>Change one word</summary>
        {rules.length === 0 ? <p className="form-note">No blocked words yet.</p> : null}
        {rules.map((rule, index) => {
          const shownAction = rule.override ? rule.action : action;
          const shownTimeout = rule.override ? rule.timeoutSec : fallbackTimeout;
          return (
            <div key={`${rule.word}-${index}`} className="custom-offset" data-testid={`blocked-word-${index}`}>
              <span>{rule.word}</span>
              <label>
                What happens
                <select
                  aria-label={`What happens for ${rule.word}`}
                  value={shownAction}
                  onChange={(event) => editRule(index, { action: event.target.value as FilterAction })}
                >
                  <option value="delete">Delete the message</option>
                  <option value="timeout">Timeout</option>
                  <option value="ban">Ban</option>
                </select>
              </label>
              <label>
                Timeout (seconds)
                <input
                  aria-label={`Timeout for ${rule.word}`}
                  value={String(shownTimeout)}
                  inputMode="numeric"
                  onChange={(event) => {
                    const seconds = Number(event.target.value);
                    editRule(index, { timeoutSec: Number.isFinite(seconds) ? seconds : shownTimeout });
                  }}
                />
              </label>
            </div>
          );
        })}
      </details>
      <button
        type="button"
        className="ghost"
        disabled={busy}
        onClick={() => onSave(compileBlockedWords(rules, action, fallbackTimeout))}
      >
        Save blocked words
      </button>
    </>
  );
}

/** A whole-number input that commits on blur or Enter, the same commit point the page's other numeric boxes use. */
function FilterNumberField({
  label,
  testId,
  value,
  disabled,
  onSave,
}: {
  label: string;
  testId: string;
  value: number;
  disabled: boolean;
  onSave: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(String(value));
  }, [value]);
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
          onSave(Math.max(0, Math.round(Number(text) || 0)));
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
}

/** One filter rule's shared shape. Links has no thresholds, so they are optional. */
type FilterRule = { enabled: boolean; action: "delete" | "timeout"; timeoutSec: number; minLength?: number; maxPercent?: number; exemptRegulars: boolean };

/**
 * One filter rule (links, caps, or symbols) in the uniform shape every rule
 * shares: an Enabled toggle, an Action choice, the Timeout only when the
 * action is Timeout, the caps/symbols thresholds, and the one exempt footer.
 * Every change hands the whole rule object back through `onRule`, which
 * spreads it over the current stored rule before saving.
 */
function FilterRuleEditor({
  testId,
  label,
  rule,
  hasThresholds,
  busy,
  onRule,
}: {
  testId: string;
  label: string;
  rule: FilterRule;
  hasThresholds: boolean;
  busy: boolean;
  onRule: (next: FilterRule) => void;
}) {
  return (
    <>
      <CheckRow testId={`bot-filter-${testId}-enabled`} checked={rule.enabled} disabled={busy} onChange={(enabled) => onRule({ ...rule, enabled })}>
        {label}
      </CheckRow>
      <label>
        Action
        <select
          data-testid={`bot-filter-${testId}-action`}
          disabled={busy}
          value={rule.action}
          onChange={(event) => onRule({ ...rule, action: event.target.value as "delete" | "timeout" })}
        >
          <option value="delete">Delete</option>
          <option value="timeout">Timeout</option>
        </select>
      </label>
      {rule.action === "timeout" ? (
        <FilterNumberField
          label="Timeout (seconds)"
          testId={`bot-filter-${testId}-timeout`}
          value={rule.timeoutSec}
          disabled={busy}
          onSave={(timeoutSec) => onRule({ ...rule, timeoutSec })}
        />
      ) : null}
      {hasThresholds ? (
        <>
          <FilterNumberField
            label="Minimum length"
            testId={`bot-filter-${testId}-min-length`}
            value={rule.minLength ?? 0}
            disabled={busy}
            onSave={(minLength) => onRule({ ...rule, minLength })}
          />
          <FilterNumberField
            label="Max %"
            testId={`bot-filter-${testId}-max-percent`}
            value={rule.maxPercent ?? 0}
            disabled={busy}
            onSave={(maxPercent) => onRule({ ...rule, maxPercent })}
          />
        </>
      ) : null}
      <CheckRow
        testId={`bot-filter-${testId}-exempt-regulars`}
        checked={rule.exemptRegulars}
        disabled={busy}
        onChange={(exemptRegulars) => onRule({ ...rule, exemptRegulars })}
      >
        Regulars are exempt
      </CheckRow>
      <p className="form-note">
        {rule.exemptRegulars
          ? "Moderators, the broadcaster, and regulars are exempt from this rule."
          : "Moderators and the broadcaster are exempt from this rule."}
      </p>
    </>
  );
}

type Run = (work: () => Promise<BotSnapshot>) => Promise<boolean>;

/** The regulars list editor: the current list with a remove per login, and an add row. */
function RegularsEditor({
  regulars,
  busy,
  onSave,
}: {
  regulars: readonly string[];
  busy: boolean;
  onSave: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  function add(): void {
    const login = draft.trim().toLowerCase();
    if (!login || regulars.includes(login)) return;
    onSave([...regulars, login]);
    setDraft("");
  }
  return (
    <div data-testid="bot-regulars">
      <h4>Regulars</h4>
      <p className="form-note">Regulars are the people you trust in chat. They can use commands set to Regulars and up, and you can exempt them from the filters.</p>
      <ul className="tts-list">
        {regulars.length === 0 ? <li>No regulars yet.</li> : null}
        {regulars.map((login) => (
          <li key={login}>
            <p className="tts-line">
              <strong>{login}</strong>
              <button
                type="button"
                className="ghost"
                data-testid={`bot-regular-remove-${login}`}
                aria-label={`Remove ${login}`}
                disabled={busy}
                onClick={() => onSave(regulars.filter((item) => item !== login))}
              >
                Remove
              </button>
            </p>
          </li>
        ))}
      </ul>
      <div className="custom-offset">
        <input
          data-testid="bot-regulars-input"
          value={draft}
          placeholder="Login name"
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") add();
          }}
        />
        <button type="button" className="ghost" data-testid="bot-regulars-add" disabled={busy || !draft.trim()} onClick={add}>
          Add regular
        </button>
      </div>
    </div>
  );
}

function QuoteDraft({ busy, onAdd }: { busy: boolean; onAdd: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState("");
  return (
    <label>
      New quote
      <textarea data-testid="quote-text" value={text} rows={2} onChange={(event) => setText(event.target.value)} placeholder="Type one quote" />
      <button
        type="button"
        className="ghost"
        data-testid="quote-add"
        disabled={busy || !text.trim()}
        onClick={() => {
          const next = text.trim();
          if (!next) return;
          void onAdd(next).then((saved) => {
            if (saved) setText("");
          });
        }}
      >
        Add quote
      </button>
    </label>
  );
}

function ShoutoutClipFields({
  busy,
  onOpenOverlay,
}: {
  busy: boolean;
  onOpenOverlay?: (focus: OverlayFocus) => void;
}) {
  const [clips, setClips] = useState<ShoutoutClipSettings>(defaultShoutoutClips());
  const [channel, setChannel] = useState("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    void api()?.shoutoutClipState?.().then((state) => {
      setClips(state);
    }).catch(() => undefined);
  }, []);

  function save(patch: Partial<ShoutoutClipSettings>): void {
    const next = { ...clips, ...patch };
    setClips(next);
    setStatus("");
    void api()?.saveShoutoutClips(patch).then(setClips).catch((err: unknown) => {
      setStatus(err instanceof Error ? err.message : "Could not save shoutout clips.");
    });
  }

  return (
    <>
      <label>
        Clip player
        <select
          data-testid="shoutout-player"
          value={clips.player}
          disabled={busy}
          onChange={(event) => save({ player: event.target.value as ClipPlayerPreference })}
        >
          <option value="clean">Clean video</option>
          <option value="official">Official Twitch player</option>
        </select>
      </label>
      <p className="form-note">Clean video uses Twitch's website player data; it may stop working if Twitch changes it. The official player is the fallback, and it is the only player when that option is selected.</p>
      <label>
        Clip choice
        <select
          data-testid="shoutout-choice"
          value={clips.choice}
          disabled={busy}
          onChange={(event) => save({ choice: event.target.value as ClipChoice })}
        >
          <option value="random">Random</option>
          <option value="views">Most viewed</option>
          <option value="latest">Latest</option>
          <option value="featured">Featured only</option>
        </select>
      </label>
      <label>
        Maximum length in seconds
        <input
          data-testid="shoutout-max"
          value={String(clips.maxSeconds)}
          disabled={busy}
          onChange={(event) => setClips({ ...clips, maxSeconds: Number(event.target.value) })}
          onBlur={() => save({ maxSeconds: clips.maxSeconds })}
        />
      </label>
      <label>
        Per-channel cooldown in seconds
        <input
          data-testid="shoutout-cooldown"
          value={String(clips.cooldownSec)}
          disabled={busy}
          onChange={(event) => setClips({ ...clips, cooldownSec: Number(event.target.value) })}
          onBlur={() => save({ cooldownSec: clips.cooldownSec })}
        />
      </label>
      <CheckRow checked={clips.raidEnabled} disabled={busy} onChange={(raidEnabled) => save({ raidEnabled })}>
        Play a clip when someone raids
      </CheckRow>
      <label>
        Minimum raid viewers
        <input
          data-testid="shoutout-raid-min"
          value={String(clips.raidMinViewers)}
          disabled={busy}
          onChange={(event) => setClips({ ...clips, raidMinViewers: Number(event.target.value) })}
          onBlur={() => save({ raidMinViewers: clips.raidMinViewers })}
        />
      </label>
      <p className="form-note">0 plays a clip for every raid. The clip waits for the raid delay, then for the raid thank-you if one is being read aloud.</p>
      <ShoutoutVolumeControl label="Clip volume" testId="shoutout-volume" disabled={busy} />
      <CheckRow
        id="shoutout-normalize"
        checked={clips.normalizeLoudness}
        disabled={busy}
        onChange={(normalizeLoudness) => save({ normalizeLoudness })}
      >
        Level clip loudness
      </CheckRow>
      <p className="form-note">On by default. The Clip volume slider here sets how loud the leveled clip is. The same slider is on Overlay → Audio. The official Twitch player can't use it.</p>
      <p className="form-note">Position and resize the clip on the Shoutout widget.</p>
      <OverlayJump pane="layout" widgetType="builtin.shoutout" testId="shoutout-open-overlay" onOpen={onOpenOverlay}>
        Open the Shoutout widget
      </OverlayJump>
      <label>
        Test channel
        <input data-testid="shoutout-test-channel" value={channel} onChange={(event) => setChannel(event.target.value)} />
      </label>
      <button
        type="button"
        className="ghost"
        data-testid="shoutout-test"
        disabled={busy}
        onClick={() => {
          setStatus("");
          void api()?.testShoutoutClip(channel).then((result) => {
            setStatus(result.message);
          }).catch((err: unknown) => {
            setStatus(err instanceof Error ? err.message : "Could not play a test clip.");
          });
        }}
      >
        Play test clip
      </button>
      {status ? <p className="form-note" data-testid="shoutout-status">{status}</p> : null}
    </>
  );
}

export function BotLibrary(props: {
  state: BotSnapshot;
  busy: boolean;
  run: Run;
  setError: (message: string) => void;
  shoutout: ShoutoutSettings;
  setShoutout: Dispatch<SetStateAction<ShoutoutSettings>>;
  quoteImport: string;
  setQuoteImport: Dispatch<SetStateAction<string>>;
  blockedWords: readonly BlockedWord[];
  onOpenEvents?: () => void;
  filtersReady: boolean;
  enabledIds?: readonly string[];
  onOpenOverlay?: (focus: OverlayFocus) => void;
  part: "quotes" | "shoutouts" | "timers" | "moderation";
  shared?: { words: readonly BlockedWord[]; bot: boolean; speech: boolean; ask: boolean } | null;
  onShared?: (next: { words: BlockedWord[]; bot: boolean; speech: boolean; ask: boolean }) => void;
  /** The regulars list. Only the Bot tab passes it; the Safety rail leaves it out. */
  regulars?: readonly string[];
  /** The Bot Moderation tab shows its own unified Activity view, so this card's copy stays out there. */
  hideActivity?: boolean;
}) {
  const { state, busy, run, setError, shoutout, setShoutout, quoteImport, setQuoteImport, blockedWords, filtersReady, onOpenOverlay } = props;
  const enabled = props.enabledIds ?? visiblePlatforms().map((entry) => entry.id);
  const showTwitch = enabled.includes("twitch");
  // The page banner at the top is easy to miss from a card further down, and
  // when the bot server is unreachable it already names the same failure. Each
  // card gets the failed action's own sentence, next to the control that ran it.
  const [actionError, setActionError] = useState("");

  /**
   * Run one mutation through the page's shared busy/error runner, but keep its
   * message here too. The runner already reports the page banner; this is the
   * per-action copy. A success clears it, exactly like the page's own error.
   */
  async function runAction(work: () => Promise<BotSnapshot>): Promise<boolean> {
    setActionError("");
    return run(async () => {
      try {
        return await work();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "That bot change failed.");
        throw err;
      }
    });
  }
  return (
<>
      {actionError ? <p className="form-error" role="alert" data-testid="bot-library-error">{actionError}</p> : null}
      {props.part === "shoutouts" && showTwitch ? (
      <section className="bot-card" data-testid="shoutouts" data-bot-anchor="shoutouts">
        <h3 title="The !so line, who can use it, and the clip that plays on the overlay.">Shoutouts</h3>
        <p className="form-note">Type !so name, !so @name, a twitch.tv link, or !so as a reply. A clip from that channel plays on the overlay. Mods can type !stopclip. A custom !so still works for people who are not allowed to use this one.</p>
        <label>
          Shoutout line
          <textarea value={shoutout.template} onChange={(event) => setShoutout({ ...shoutout, template: event.target.value })} />
        </label>
        <CheckRow checked={shoutout.helix} disabled={busy} title="The bot account needs permission to send Twitch shoutouts." onChange={(helix) => setShoutout({ ...shoutout, helix })}>
          Also send Twitch's own shoutout when the bot is a moderator.
        </CheckRow>
        <p className="form-note">Who can use !so. The broadcaster always can. If nothing here is checked, only they can.</p>
        <CheckRow checked={shoutout.audience.mods} disabled={busy} onChange={(mods) => setShoutout({ ...shoutout, audience: { ...shoutout.audience, mods } })}>
          Mods
        </CheckRow>
        <CheckRow checked={shoutout.audience.vips} disabled={busy} onChange={(vips) => setShoutout({ ...shoutout, audience: { ...shoutout.audience, vips } })}>
          VIPs
        </CheckRow>
        <CheckRow checked={shoutout.audience.subscribers} disabled={busy} onChange={(subscribers) => setShoutout({ ...shoutout, audience: { ...shoutout.audience, subscribers } })}>
          Subscribers
        </CheckRow>
        <CheckRow checked={shoutout.audience.followers} disabled={busy} onChange={(followers) => setShoutout({ ...shoutout, audience: { ...shoutout.audience, followers } })}>
          Followers
        </CheckRow>
        <CheckRow checked={shoutout.audience.everyone} disabled={busy} onChange={(everyone) => setShoutout({ ...shoutout, audience: { ...shoutout.audience, everyone } })}>
          Everyone
        </CheckRow>
        <p className="form-note">A viewer can use !so when any checked group includes them. Followers asks Twitch if that viewer follows. If that permission is missing, the shoutout says so instead of assuming they do not follow.</p>
        <ShoutoutClipFields busy={busy} onOpenOverlay={onOpenOverlay} />
        <button type="button" className="ghost" disabled={busy} onClick={() => void runAction(() => api()!.botSaveExtras({ shoutout }))}>
          Save shoutout
        </button>
      </section>
      ) : null}

      {props.part === "quotes" ? (
      <section className="bot-card" data-testid="bot-quotes">
        <h3>Quotes</h3>
        <p className="form-note">Viewers type !quote. Mods can add and remove. Numbers do not shuffle.</p>
        <ul className="tts-list">
          {state.quotes.length === 0 ? <li>No quotes yet.</li> : null}
          {state.quotes.map((quote) => (
            <li key={quote.id}>
              <p className="tts-line">
                <strong>#{quote.id}</strong>
                <span>{quote.by}</span>
              </p>
              <p>{quote.text}</p>
              <button
                type="button"
                className="ghost"
                data-testid={`quote-remove-${quote.id}`}
                disabled={busy}
                onClick={() => void runAction(() => api()!.botSaveExtras({ quotes: state.quotes.filter((item) => item.id !== quote.id), replaceQuotes: true }))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <QuoteDraft busy={busy} onAdd={(text) => runAction(() => api()!.botSaveExtras({ quotes: [text] }))} />
        <details className="more-disclosure">
          <summary>Import a saved list</summary>
          <label>
            Import quotes, one JSON list
            <textarea value={quoteImport} onChange={(event) => setQuoteImport(event.target.value)} placeholder='["first quote", {"text": "second"}]' />
          </label>
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => {
              try {
                const quotes = JSON.parse(quoteImport) as unknown;
                if (!Array.isArray(quotes)) {
                  setError("Paste a JSON list of quotes.");
                  return;
                }
                void runAction(() => api()!.botSaveExtras({ quotes })).then(() => setQuoteImport(""));
              } catch {
                setError("That quote list could not be read.");
              }
            }}
          >
            Import quotes
          </button>
        </details>
      </section>
      ) : null}

      {props.part === "timers" ? (
      <>
      <section className="bot-card">
        <h3 title="Messages the bot posts on an interval while you stream. Sound timers are on Alerts & Rewards.">Chat timers</h3>
        {state.timers.map((timer) => (
          <TimerEditor
            key={timer.id}
            timer={timer}
            busy={busy}
            enabledIds={enabled}
            onSave={(input) => runAction(() => api()!.botSaveTimer(input))}
            onDelete={() => runAction(() => api()!.botDeleteTimer(timer.id))}
          />
        ))}
        <h3>New timer</h3>
        <TimerEditor busy={busy} timer={null} enabledIds={enabled} onSave={(input) => runAction(() => api()!.botSaveTimer(input))} />
      </section>

      <section className="bot-card" data-testid="thank-viewers-link">
        <h3>Thank viewers in chat</h3>
        <p className="form-note">
          Each event's chat reply is set with its alert, under Events → Alerts. A hidden notice still does not get a thank-you.
        </p>
        {props.onOpenEvents ? (
          <button type="button" className="ghost" onClick={props.onOpenEvents}>
            Open Events → Alerts
          </button>
        ) : null}
      </section>
      </>
      ) : null}

      {props.part === "moderation" ? (
      <>
      <section className="bot-card" data-testid="bot-filters" data-bot-anchor="filters">
        <h3>Filters</h3>
        <PlatformChecks
          target={state.filters.platforms}
          disabled={busy}
          enabledIds={enabled}
          onChange={(platforms) => void runAction(() => api()!.botSaveFilters({ platforms }))}
        />
        <FilterRuleEditor
          testId="links"
          label="Delete links unless a mod used !permit"
          rule={state.filters.links}
          hasThresholds={false}
          busy={busy}
          onRule={(links) => void runAction(() => api()!.botSaveFilters({ links }))}
        />
        <FilterRuleEditor
          testId="caps"
          label="Caps limit"
          rule={state.filters.caps}
          hasThresholds
          busy={busy}
          onRule={(caps) => void runAction(() => api()!.botSaveFilters({ caps }))}
        />
        <FilterRuleEditor
          testId="symbols"
          label="Symbol spam limit"
          rule={state.filters.symbols}
          hasThresholds
          busy={busy}
          onRule={(symbols) => void runAction(() => api()!.botSaveFilters({ symbols }))}
        />
        {props.regulars ? (
          <RegularsEditor
            regulars={props.regulars}
            busy={busy}
            onSave={(next) => void runAction(() => api()!.botSaveRegulars(next))}
          />
        ) : null}
        <CheckRow
          testId="bot-filter-blacklist-exempt-regulars"
          checked={state.filters.blacklistExemptRegulars}
          disabled={busy}
          onChange={(blacklistExemptRegulars) => void runAction(() => api()!.botSaveFilters({ blacklistExemptRegulars }))}
        >
          Regulars are exempt
        </CheckRow>
        <BlockedWords
          blacklist={props.shared ? props.shared.words : blockedWords}
          ready={props.onShared ? props.shared != null : filtersReady}
          busy={busy}
          features={props.shared ? { bot: props.shared.bot, speech: props.shared.speech, ask: props.shared.ask } : undefined}
          onFeatures={(features) => {
            if (!props.shared || !props.onShared) return;
            props.onShared({ ...props.shared, words: [...props.shared.words], ...features });
          }}
          onSave={(blacklist) => {
            if (props.onShared && props.shared) {
              props.onShared({ ...props.shared, words: blacklist });
              return;
            }
            void runAction(() => api()!.botSaveFilters({ blacklist }));
          }}
        />
      </section>

      {props.hideActivity ? null : (
      <section className="bot-card" data-testid="bot-activity">
        <h3>Bot activity</h3>
        <p className="form-note">What this bot just did. Timeouts, bans, and deletes from chat are in the mod log.</p>
        <ul className="tts-recent">
          {state.log.length === 0 ? <li>No bot activity yet.</li> : null}
          {state.log.slice().reverse().map((entry, index) => (
            <li key={`${entry.t}-${index}`}>
              <strong>{entry.action}</strong> <em>{entry.user}</em>
              {entry.by.startsWith(SYNTHETIC_TAG_PREFIX) ? <span> via assistant {entry.by.slice(SYNTHETIC_TAG_PREFIX.length) || "unknown"}</span> : null}
              <p>{entry.text}</p>
            </li>
          ))}
        </ul>
      </section>
      )}
      </>
      ) : null}
</>
  );
}
