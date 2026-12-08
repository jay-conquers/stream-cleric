import { api } from "../api";
import { brand } from "../../shared/brand";
import type { Dispatch, SetStateAction } from "react";
import type { BotSnapshot } from "../../shared/api";
import type { ShoutoutSettings, ThanksSettings } from "../../../packages/bot/src/model";
import { CheckRow } from "./CheckRow";
import { visiblePlatforms } from "../../shared/platform/selection";
import { PlatformChecks, TimerEditor } from "./bot-editors";

const THANK_ROWS: { key: keyof ThanksSettings; label: string }[] = [
  { key: "follow", label: "Follow" },
  { key: "sub", label: "Subscription" },
  { key: "resub", label: "Resubscription" },
  { key: "subgift", label: "Gifted sub" },
  { key: "cheer", label: "Cheer" },
  { key: "raid", label: "Raid" },
  { key: "redemption", label: "Channel point redeem" },
];

type Run = (work: () => Promise<BotSnapshot>) => Promise<boolean>;

export function BotLibrary(props: {
  state: BotSnapshot;
  busy: boolean;
  run: Run;
  setError: (message: string) => void;
  shoutout: ShoutoutSettings;
  setShoutout: Dispatch<SetStateAction<ShoutoutSettings>>;
  quoteImport: string;
  setQuoteImport: Dispatch<SetStateAction<string>>;
  thanks: ThanksSettings;
  setThanks: Dispatch<SetStateAction<ThanksSettings>>;
  words: string;
  setWords: Dispatch<SetStateAction<string>>;
  filterAction: "delete" | "timeout" | "ban";
  setFilterAction: Dispatch<SetStateAction<"delete" | "timeout" | "ban">>;
  filterTimeout: string;
  setFilterTimeout: Dispatch<SetStateAction<string>>;
  enabledIds?: readonly string[];
}) {
  const { state, busy, run, setError, shoutout, setShoutout, quoteImport, setQuoteImport, thanks, setThanks, words, setWords, filterAction, setFilterAction, filterTimeout, setFilterTimeout } = props;
  const enabled = props.enabledIds ?? visiblePlatforms().map((entry) => entry.id);
  const showTwitch = enabled.includes("twitch");
  return (
<>
      {showTwitch ? (
      <section className="bot-card">
        <h3>Shoutout</h3>
        <p className="form-note">Mods type !so name. A custom !so still works for everyone else.</p>
        <label>
          Shoutout line
          <textarea value={shoutout.template} onChange={(event) => setShoutout({ ...shoutout, template: event.target.value })} />
        </label>
        <CheckRow checked={shoutout.helix} disabled={busy} onChange={(helix) => setShoutout({ ...shoutout, helix })}>
          Also send a Twitch shoutout when the bot token has moderator:manage:shoutouts
        </CheckRow>
        <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.botSaveExtras({ shoutout }))}>
          Save shoutout
        </button>
      </section>
      ) : null}

      <section className="bot-card">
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
            </li>
          ))}
        </ul>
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
              void run(() => api()!.botSaveExtras({ quotes })).then(() => setQuoteImport(""));
            } catch {
              setError("That quote list could not be read.");
            }
          }}
        >
          Import quotes
        </button>
      </section>

      <section className="bot-card">
        <h3>Thank viewers in chat</h3>
        <p className="form-note">
          Off until you turn one on. The bot account posts the line when that notice is shown in chat. A hidden notice, or a duplicate {brand.displayName} already dropped, does not get a thank-you. Gifted subs from the same person a few seconds apart become one line.
        </p>
        {THANK_ROWS.map((row) => (
          <div key={row.key}>
            <CheckRow
              checked={thanks[row.key].enabled}
              disabled={busy}
              onChange={(enabled) => setThanks({ ...thanks, [row.key]: { ...thanks[row.key], enabled } })}
            >
              {row.label}
            </CheckRow>
            <label>
              {row.label} line
              <input
                value={thanks[row.key].template}
                onChange={(event) => setThanks({ ...thanks, [row.key]: { ...thanks[row.key], template: event.target.value } })}
              />
            </label>
          </div>
        ))}
        <p className="form-note">Insert name, amount, or count: {"{user}"} {"{amount}"} {"{count}"}</p>
        <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.botSaveExtras({ thanks }))}>
          Save thank-yous
        </button>
      </section>

      <section className="bot-card">
        <h3>Chat timers</h3>
        {state.timers.map((timer) => (
          <TimerEditor
            key={timer.id}
            timer={timer}
            busy={busy}
            enabledIds={enabled}
            onSave={(input) => run(() => api()!.botSaveTimer(input))}
            onDelete={() => run(() => api()!.botDeleteTimer(timer.id))}
          />
        ))}
        <h3>New timer</h3>
        <TimerEditor busy={busy} timer={null} enabledIds={enabled} onSave={(input) => run(() => api()!.botSaveTimer(input))} />
      </section>

      <section className="bot-card">
        <h3>Filters</h3>
        <PlatformChecks
          target={state.filters.platforms}
          disabled={busy}
          enabledIds={enabled}
          onChange={(platforms) => void run(() => api()!.botSaveFilters({ platforms }))}
        />
        <CheckRow
          checked={state.filters.links.enabled}
          onChange={(enabled) => void run(() => api()!.botSaveFilters({ links: { enabled, action: "delete", timeoutSec: 30 } }))}
        >
          Delete links unless a mod used !permit
        </CheckRow>
        <CheckRow
          checked={state.filters.caps.enabled}
          onChange={(enabled) => void run(() => api()!.botSaveFilters({ caps: { ...state.filters.caps, enabled } }))}
        >
          Caps limit ({state.filters.caps.maxPercent}% after {state.filters.caps.minLength} letters)
        </CheckRow>
        <CheckRow
          checked={state.filters.symbols.enabled}
          onChange={(enabled) => void run(() => api()!.botSaveFilters({ symbols: { ...state.filters.symbols, enabled } }))}
        >
          Symbol spam limit
        </CheckRow>
        <label>
          Block these words
          <textarea value={words} onChange={(event) => setWords(event.target.value)} placeholder="One word per line" />
        </label>
        <label>
          What happens
          <select value={filterAction} onChange={(event) => setFilterAction(event.target.value as "delete" | "timeout" | "ban")}>
            <option value="delete">Delete the message</option>
            <option value="timeout">Timeout</option>
            <option value="ban">Ban</option>
          </select>
        </label>
        <label>
          Timeout (seconds)
          <input value={filterTimeout} onChange={(event) => setFilterTimeout(event.target.value)} inputMode="numeric" />
        </label>
        <button
          type="button"
          className="ghost"
          disabled={busy}
          onClick={() => {
            const action = filterAction;
            const timeoutSec = Number(filterTimeout) || 60;
            const blacklist = words
              .split(/\n/)
              .map((line) => line.trim())
              .filter(Boolean)
              .map((word) => ({ word, action, timeoutSec }));
            void run(() => api()!.botSaveFilters({ blacklist }));
          }}
        >
          Save blocked words
        </button>
      </section>

      <section className="bot-card">
        <h3>Bot activity</h3>
        <ul className="tts-recent">
          {state.log.length === 0 ? <li>No bot activity yet.</li> : null}
          {state.log.slice().reverse().map((entry, index) => (
            <li key={`${entry.t}-${index}`}>
              <strong>{entry.action}</strong> <em>{entry.user}</em>
              <p>{entry.text}</p>
            </li>
          ))}
        </ul>
      </section>
</>
  );
}
