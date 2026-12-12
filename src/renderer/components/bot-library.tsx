import { api } from "../api";
import { brand } from "../../shared/brand";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { BotSnapshot } from "../../shared/api";
import type { ShoutoutSettings, ThanksSettings } from "../../shared/bot-model";
import type { OverlayLayoutScreen } from "../../shared/overlay-layout";
import { defaultShoutoutClips, type ClipChoice, type ClipPlayerPreference, type ShoutoutClipSettings } from "../../shared/shoutout-play";
import {
  classicShoutoutBox,
  clampClipBox,
  DEFAULT_OVERLAY_HEIGHT,
  DEFAULT_OVERLAY_WIDTH,
  presetShoutoutBox,
  sameClipBox,
  type ClipBox,
  type ClipPlacementPreset,
} from "../../shared/shoutout-box";
import { CheckRow } from "./CheckRow";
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
}: {
  blacklist: readonly BlockedWord[];
  ready: boolean;
  busy: boolean;
  onSave: (blacklist: BlockedWord[]) => void;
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
      <label>
        Block these words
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

interface ClipCanvas {
  width: number;
  height: number;
  name: string;
  layoutOn: boolean;
  widgetId: string;
  rotation: number;
  widgetBox: ClipBox | null;
}

const EMPTY_CANVAS: ClipCanvas = {
  width: DEFAULT_OVERLAY_WIDTH,
  height: DEFAULT_OVERLAY_HEIGHT,
  name: "",
  layoutOn: false,
  widgetId: "",
  rotation: 0,
  widgetBox: null,
};

function canvasFrom(screen: OverlayLayoutScreen): ClipCanvas {
  const layout = screen.active ? screen.layout : null;
  const widget = layout?.widgets.find((item) => item.type === "builtin.shoutout");
  return {
    width: layout?.width ?? DEFAULT_OVERLAY_WIDTH,
    height: layout?.height ?? DEFAULT_OVERLAY_HEIGHT,
    name: layout?.name ?? "",
    layoutOn: Boolean(screen.active && layout),
    widgetId: widget?.id ?? "",
    rotation: widget?.transform.rotation ?? 0,
    widgetBox: widget
      ? { x: widget.transform.x, y: widget.transform.y, width: widget.transform.width, height: widget.transform.height }
      : null,
  };
}

function ShoutoutClipFields({ busy }: { busy: boolean }) {
  const [clips, setClips] = useState<ShoutoutClipSettings>(defaultShoutoutClips());
  const [canvas, setCanvas] = useState<ClipCanvas>(EMPTY_CANVAS);
  const [channel, setChannel] = useState("");
  const [status, setStatus] = useState("");
  const [moving, setMoving] = useState(false);
  const [draft, setDraft] = useState<{ key: string; text: { x: string; y: string; width: string; height: string } } | null>(null);

  const activeBox: ClipBox = canvas.widgetBox
    ?? (clips.placement.kind === "box" ? clips.placement : classicShoutoutBox(canvas));
  const fallback = !canvas.widgetBox && clips.placement.kind !== "box";
  const boxKey = `${activeBox.x}:${activeBox.y}:${activeBox.width}:${activeBox.height}`;
  const boxText = draft?.key === boxKey
    ? draft.text
    : { x: String(activeBox.x), y: String(activeBox.y), width: String(activeBox.width), height: String(activeBox.height) };
  const boxRef = useRef<{ key: string; text: { x: string; y: string; width: string; height: string } } | null>(null);

  useEffect(() => {
    void api()?.shoutoutClipState?.().then((state) => {
      setClips(state);
    }).catch(() => undefined);
    void api()?.overlayLayoutScreen?.().then((screen) => setCanvas(canvasFrom(screen))).catch(() => undefined);
  }, []);

  function save(patch: Partial<ShoutoutClipSettings>): void {
    const next = { ...clips, ...patch };
    setClips(next);
    setStatus("");
    void api()?.saveShoutoutClips(patch).then(setClips).catch((err: unknown) => {
      setStatus(err instanceof Error ? err.message : "Could not save shoutout clips.");
    });
  }

  function showNumbers(box: ClipBox): void {
    const text = { x: String(box.x), y: String(box.y), width: String(box.width), height: String(box.height) };
    const key = `${box.x}:${box.y}:${box.width}:${box.height}`;
    boxRef.current = { key, text };
    setDraft({ key, text });
  }

  async function commitBox(box: ClipBox, asDefault: boolean): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setStatus("");
    setMoving(true);
    try {
      if (!canvas.layoutOn) {
        setClips(await bridge.saveShoutoutClips(asDefault ? { placement: { kind: "default" } } : { placement: { kind: "box", ...box } }));
        return;
      }
      if (asDefault && !canvas.widgetId && clips.placement.kind === "default") return;
      let id = canvas.widgetId;
      let added = false;
      if (!id) {
        const addedScreen = await bridge.addOverlayWidget("builtin.shoutout");
        added = true;
        id = addedScreen.layout?.widgets.find((item) => item.type === "builtin.shoutout")?.id ?? "";
        if (!id) throw new Error("Could not add the shoutout clip.");
      }
      try {
        setCanvas(canvasFrom(await bridge.commitOverlayWidget(id, { ...box, rotation: canvas.rotation })));
      } catch (err) {
        if (added) {
          const removed = await bridge.removeOverlayWidget(id).catch(() => null);
          if (removed) setCanvas(canvasFrom(removed));
        }
        throw err;
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Could not move the shoutout clip.");
    } finally {
      setMoving(false);
    }
  }

  function commitNumbers(): void {
    const raw = boxRef.current?.key === boxKey ? boxRef.current.text : boxText;
    const parsed = { x: Number(raw.x), y: Number(raw.y), width: Number(raw.width), height: Number(raw.height) };
    if (!Object.values(parsed).every((value) => Number.isFinite(value))) {
      showNumbers(activeBox);
      return;
    }
    const box = clampClipBox(parsed, canvas);
    if (sameClipBox(box, activeBox)) {
      showNumbers(box);
      return;
    }
    void commitBox(box, false);
  }

  const selected: ClipPlacementPreset | "" = fallback
    ? "default"
    : sameClipBox(activeBox, classicShoutoutBox(canvas))
      ? "default"
      : sameClipBox(activeBox, presetShoutoutBox("large", canvas))
        ? "large"
        : sameClipBox(activeBox, presetShoutoutBox("corner", canvas))
          ? "corner"
          : sameClipBox(activeBox, presetShoutoutBox("full", canvas))
            ? "full"
            : "";
  const placeBusy = busy || moving;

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
      <CheckRow
        id="shoutout-normalize"
        checked={clips.normalizeLoudness}
        disabled={busy}
        onChange={(normalizeLoudness) => save({ normalizeLoudness })}
      >
        Level clip loudness
      </CheckRow>
      <p className="form-note">On by default. Each clean clip is measured once and held at one loudness for the whole clip, then the Shoutout clips slider on Overlay sets how loud that is. If leveling cannot run, the clip plays at that slider. The official Twitch player cannot use it.</p>
      <p><strong>Clip size and position</strong></p>
      <div className="shoutout-presets" data-testid="shoutout-placement">
        {([
          ["default", "Default spot"],
          ["large", "Large centered"],
          ["corner", "Corner"],
          ["full", "Full screen"],
        ] as const).map(([preset, label]) => (
          <button
            key={preset}
            type="button"
            className={selected === preset ? "primary" : "ghost"}
            data-testid={`shoutout-place-${preset}`}
            aria-pressed={selected === preset}
            disabled={placeBusy}
            onClick={() => {
              if (preset === "default") void commitBox(classicShoutoutBox(canvas), true);
              else void commitBox(presetShoutoutBox(preset, canvas), false);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="shoutout-box">
        {([
          ["x", "X"],
          ["y", "Y"],
          ["width", "Width"],
          ["height", "Height"],
        ] as const).map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              data-testid={`shoutout-${key}`}
              data-shoutout-box="1"
              inputMode="numeric"
              value={boxText[key]}
              disabled={placeBusy}
              onChange={(event) => {
                const text = { ...(boxRef.current?.key === boxKey ? boxRef.current.text : boxText), [key]: event.target.value };
                boxRef.current = { key: boxKey, text };
                setDraft({ key: boxKey, text });
              }}
              onBlur={commitNumbers}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </label>
        ))}
      </div>
      <p className="form-note">
        {canvas.layoutOn
          ? `Pixels on ${canvas.name || "this layout"}, ${canvas.width}×${canvas.height}. Drag Shoutout clip in the overlay editor to move it. Each OBS scene can use its own layout, and each layout keeps its own spot. Default spot stays the top center until you pick a spot.`
          : "Pixels on the 1920×1080 overlay page. Default spot is the small player at the top center. Turn on the layout editor, then drag Shoutout clip, to give each OBS scene its own spot."}
      </p>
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
  thanks: ThanksSettings;
  setThanks: Dispatch<SetStateAction<ThanksSettings>>;
  blockedWords: readonly BlockedWord[];
  filtersReady: boolean;
  enabledIds?: readonly string[];
}) {
  const { state, busy, run, setError, shoutout, setShoutout, quoteImport, setQuoteImport, thanks, setThanks, blockedWords, filtersReady } = props;
  const thankFocus = useRef<HTMLInputElement | null>(null);
  function insertThank(token: string): void {
    const input = thankFocus.current;
    const key = (input?.dataset.thank as keyof ThanksSettings | undefined) ?? "follow";
    const current = thanks[key].template;
    const start = input?.dataset.thank === key ? input.selectionStart ?? current.length : current.length;
    const end = input?.dataset.thank === key ? input.selectionEnd ?? start : start;
    const template = `${current.slice(0, start)}${token}${current.slice(end)}`;
    setThanks({ ...thanks, [key]: { ...thanks[key], template } });
  }
  const enabled = props.enabledIds ?? visiblePlatforms().map((entry) => entry.id);
  const showTwitch = enabled.includes("twitch");
  return (
<>
      {showTwitch ? (
      <section className="bot-card" data-testid="shoutouts">
        <h3>Shoutouts</h3>
        <p className="form-note">Type !so name, !so @name, a twitch.tv link, or !so as a reply. A clip from that channel plays on the overlay. Mods can type !stopclip. A custom !so still works for people who are not allowed to use this one.</p>
        <label>
          Shoutout line
          <textarea value={shoutout.template} onChange={(event) => setShoutout({ ...shoutout, template: event.target.value })} />
        </label>
        <CheckRow checked={shoutout.helix} disabled={busy} title="The bot account needs moderator:manage:shoutouts." onChange={(helix) => setShoutout({ ...shoutout, helix })}>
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
        <p className="form-note">A viewer can use !so when any checked group includes them. Followers asks Twitch if that viewer follows, which needs moderator:read:followers. If that permission is missing, the shoutout says so instead of assuming they do not follow.</p>
        <ShoutoutClipFields busy={busy} />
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
              <button
                type="button"
                className="ghost"
                data-testid={`quote-remove-${quote.id}`}
                disabled={busy}
                onClick={() => void run(() => api()!.botSaveExtras({ quotes: state.quotes.filter((item) => item.id !== quote.id), replaceQuotes: true }))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <QuoteDraft busy={busy} onAdd={(text) => run(() => api()!.botSaveExtras({ quotes: [text] }))} />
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
                void run(() => api()!.botSaveExtras({ quotes })).then(() => setQuoteImport(""));
              } catch {
                setError("That quote list could not be read.");
              }
            }}
          >
            Import quotes
          </button>
        </details>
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
                data-thank={row.key}
                value={thanks[row.key].template}
                onFocus={(event) => {
                  thankFocus.current = event.currentTarget;
                }}
                onChange={(event) => setThanks({ ...thanks, [row.key]: { ...thanks[row.key], template: event.target.value } })}
              />
            </label>
          </div>
        ))}
        <div className="tts-actions">
          <span>Insert</span>
          <button type="button" className="ghost" onMouseDown={(event) => event.preventDefault()} onClick={() => insertThank("{user}")}>name</button>
          <button type="button" className="ghost" onMouseDown={(event) => event.preventDefault()} onClick={() => insertThank("{amount}")}>amount</button>
          <button type="button" className="ghost" onMouseDown={(event) => event.preventDefault()} onClick={() => insertThank("{count}")}>count</button>
        </div>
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
        <BlockedWords
          blacklist={blockedWords}
          ready={filtersReady}
          busy={busy}
          onSave={(blacklist) => void run(() => api()!.botSaveFilters({ blacklist }))}
        />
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
