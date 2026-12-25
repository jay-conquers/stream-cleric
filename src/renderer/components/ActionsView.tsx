import { allows, api } from "../api";
import { brand } from "../../shared/brand";
import { useEffect, useRef, useState } from "react";
import {
  ACTION_KIND_LABELS,
  ACTION_KIND_NOTE,
  ACTION_KINDS,
  ACTION_PLACEHOLDERS,
  actionNotices,
  clipKindOf,
  emptyRule,
  emptyStep,
  planEditorTest,
  validateRules,
  type ActionBotFacts,
  type EditorRule,
  type EditorStep,
} from "../../shared/actions-form";
import type { ActionsScreen, BotSnapshot } from "../../shared/api";
import { plainIpcError } from "../../shared/ipc-error";
import { CheckRow } from "./CheckRow";
import { SliderField } from "./SliderField";
import { PlacementControls } from "./RedeemsView";

export function ActionsView({
  state,
  overlayCount,
  onChange,
  alertVolume: _alertVolume = 1,
}: {
  state: ActionsScreen;
  overlayCount: number;
  overlayUrl: string;
  onChange: (next: ActionsScreen) => void;
  /** Redeem and action audio on the overlay. The mixer on Overlay owns the slider. */
  alertVolume?: number;
}) {
  void _alertVolume;
  // The screen from the parent is the source of truth for the saved rules
  // and the enabled flag. `rules` below is the local editing draft: it
  // resyncs from the screen whenever the user has no unsaved edits, so an
  // external change lands without clobbering an edit in progress. The log
  // and the paused flag mirror the screen locally (and follow "actions"
  // events directly) so a busy stream does not churn the parent's state on
  // every action run; only an enabled/refused change is forwarded up.
  const [rules, setRules] = useState(state.rules);
  const [selected, setSelected] = useState(state.rules[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState(state.log);
  const [paused, setPaused] = useState(state.paused);
  const [bot, setBot] = useState<ActionBotFacts | null>(null);
  const editedRef = useRef(false);
  const rule = rules.find((item) => item.id === selected) ?? rules[0] ?? null;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!editedRef.current) setRules(state.rules);
    setLog(state.log);
    setPaused(state.paused);
    setSelected((current) => (state.rules.some((item) => item.id === current) ? current : state.rules[0]?.id ?? ""));
  }, [state.rules, state.log, state.paused]);

  useEffect(() => {
    void api()?.botState().then((snap) => setBot(botFacts(snap))).catch(() => {
      setBot({ linked: false, platforms: [], thanks: {}, commands: [] });
    });
  }, []);

  useEffect(() => {
    return api()?.onEvent((event) => {
      if (event.type !== "actions") return;
      setLog(event.screen.log);
      setPaused(event.screen.paused);
      if (!event.screen.enabled || event.screen.refused) onChangeRef.current(event.screen);
    });
  }, []);

  async function save(next: EditorRule[], rollback?: EditorRule[]): Promise<void> {
    const problems = validateRules(next, { allowPrivateHttp: state.allowPrivateHttp === true });
    if (problems[0]) {
      setNotice(null);
      setError(problems[0]);
      if (rollback) setRules(rollback);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = await api()!.actionsSave(next);
      editedRef.current = false;
      onChange(saved);
      setNotice("Saved.");
    } catch (err) {
      if (rollback) setRules(rollback);
      setNotice(null);
      setError(plainIpcError(err, "Could not save actions."));
    } finally {
      setBusy(false);
    }
  }

  function update(next: EditorRule): void {
    editedRef.current = true;
    setNotice(null);
    setError(null);
    setRules((current) => current.map((item) => (item.id === next.id ? next : item)));
  }

  const status = state.refused
    ? state.message
    : paused
      ? "Actions paused because too many ran in one minute."
      : state.enabled
        ? "Actions are on."
        : "Actions are off.";

  return (
    <section className="redeems" data-testid="actions">
      <header className="redeem-bar">
        <div>
          <h2 title="Each action can run when a chat command, a channel point redeem, or another stream event happens — follows, subs, cheers, raids, tips, and more. A run can post in chat, play a sound, show an alert, read aloud with TTS, or send a webhook.">Custom actions</h2>
          <p className="form-note" data-testid="actions-purpose">Reusable multi-step actions you set up once and run from chat commands, channel point redeems, or other stream events.</p>
          <p>{status}</p>
          <p className="count">Chat, sound, and alerts run only while Run actions is on. Turning it off stops them at once.</p>
        </div>
        <div className="form-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => void api()?.actionsSkip()}>
            Skip current
          </button>
          <button type="button" className="ghost" disabled={busy} onClick={() => void api()?.actionsClear()}>
            Clear queue
          </button>
          {state.enabled && !state.refused ? (
            <button
              type="button"
              className="ghost"
              disabled={busy}
              onClick={() => {
                void api()?.actionsPanic().then(onChange).catch((err: unknown) => {
                  setError(plainIpcError(err, "Could not turn actions off."));
                });
              }}
            >
              Turn actions off
            </button>
          ) : null}
        </div>
      </header>
      {overlayCount === 0 && (
        <div className="banner" data-testid="actions-overlay-banner">
          <p>Not on stream yet. Skip and Clear only affect an overlay that is already open. A test is not kept for later.</p>
        </div>
      )}
      {log.length > 0 && (
        <ul className="count" data-testid="actions-log">
          {log.slice(-8).map((line) => (
            <li key={`${line.at}-${line.step}-${line.result}`}>{line.kind || "event"} · {line.step || "rule"} · {line.result}</li>
          ))}
        </ul>
      )}
      <div className="redeem-grid">
        <div className="reward-column">
          <button
            type="button"
            className="ghost"
            disabled={state.refused}
            onClick={() => {
              const created = emptyRule();
              editedRef.current = true;
              setNotice(null);
              setRules((current) => [...current, created]);
              setSelected(created.id);
            }}
          >
            Add action
          </button>
          <ul className="reward-list">
            {rules.length === 0 && <li className="count">No actions yet.</li>}
            {rules.map((item, index) => (
              <li key={item.id}>
                <button type="button" className={rule?.id === item.id ? "reward on" : "reward"} onClick={() => setSelected(item.id)}>
                  <strong>{item.name || "Untitled"}</strong>
                  <span>{item.enabled ? "On" : "Off"} · {item.kinds.map((kind) => ACTION_KIND_LABELS[kind as keyof typeof ACTION_KIND_LABELS] ?? kind).join(", ") || "No event"}</span>
                </button>
                <div className="form-actions">
                  <button type="button" className="ghost" disabled={index === 0} onClick={() => { editedRef.current = true; setNotice(null); setRules(move(rules, index, -1)); }}>Up</button>
                  <button type="button" className="ghost" disabled={index === rules.length - 1} onClick={() => { editedRef.current = true; setNotice(null); setRules(move(rules, index, 1)); }}>Down</button>
                </div>
              </li>
            ))}
          </ul>
          <p className="count">Save writes the order. A new action stays off until you enable it and save.</p>
        </div>
        {rule ? (
          <RuleEditor
            key={rule.id}
            rule={rule}
            error={error}
            busy={busy || state.refused}
            notices={actionNotices(rule, bot)}
            notice={notice}
            onChange={update}
            onError={(message) => {
              setNotice(null);
              setError(message);
            }}
            onSave={() => void save(rules.map((item) => (item.id === rule.id ? rule : item)))}
            onDelete={() => {
              const next = rules.filter((item) => item.id !== rule.id);
              setRules(next);
              setSelected(next[0]?.id ?? "");
              void save(next, rules);
            }}
            onTest={() => {
              const problems = validateRules([rule], { allowPrivateHttp: state.allowPrivateHttp === true });
              if (problems[0]) {
                setNotice(null);
                setError(problems[0]);
                return;
              }
              const plan = planEditorTest(rule);
              if (plan.error) {
                setNotice(null);
                setError(plan.error);
                return;
              }
              const notOnStream = overlayCount === 0 && rule.steps.some((step) => step.type === "sound" || (step.type === "alert" && step.path));
              setError(null);
              setNotice(null);
              void api()?.actionsTest(rule).then((note) => {
                if (note) setNotice(note);
                else if (overlayCount > 0) setNotice("Test sent to the overlay.");
                else if (notOnStream) setNotice("Not on stream yet. This test is not saved.");
              }).catch((err: unknown) => {
                setNotice(null);
                setError(plainIpcError(err, "The test could not run."));
              });
            }}
          />
        ) : (
          <p className="count">Add an action to choose when it runs and what it does.</p>
        )}
      </div>
    </section>
  );
}

function RuleEditor({
  rule,
  error,
  busy,
  notices,
  notice,
  onChange,
  onError,
  onSave,
  onDelete,
  onTest,
}: {
  rule: EditorRule;
  error: string | null;
  busy: boolean;
  notices: string[];
  notice: string | null;
  onChange: (rule: EditorRule) => void;
  onError: (message: string) => void;
  onSave: () => void;
  onDelete: () => void;
  onTest: () => void;
}) {
  return (
    <form className="reward-editor" onSubmit={(event) => { event.preventDefault(); onSave(); }}>
      <h3>{rule.name || "Action"}</h3>
      <label>
        Name
        <input value={rule.name} maxLength={80} onChange={(event) => onChange({ ...rule, name: event.target.value })} />
      </label>
      <CheckRow checked={rule.enabled} onChange={(enabled) => onChange({ ...rule, enabled })}>Enabled</CheckRow>
      <fieldset>
        <legend>When</legend>
        <details className="more-disclosure">
          <summary>Which events</summary>
          {ACTION_KINDS.map((kind) => (
            <CheckRow
              key={kind}
              checked={rule.kinds.includes(kind)}
              onChange={(checked) => onChange({
                ...rule,
                kinds: checked ? [...rule.kinds, kind] : rule.kinds.filter((item) => item !== kind),
              })}
            >
              {ACTION_KIND_LABELS[kind]}
            </CheckRow>
          ))}
          <p className="count">{ACTION_KIND_NOTE}</p>
        </details>
      </fieldset>
      <fieldset>
        <legend>Platforms</legend>
        <p className="count">Blank means every platform.</p>
        {(["twitch", "youtube", "kick", "rumble"] as const).map((id) => (
          <CheckRow
            key={id}
            checked={rule.platforms.includes(id)}
            onChange={(checked) => onChange({
              ...rule,
              platforms: checked ? [...rule.platforms, id] : rule.platforms.filter((item) => item !== id),
            })}
          >
            {id === "twitch" ? "Twitch" : id === "youtube" ? "YouTube" : id === "kick" ? "Kick" : "Rumble"}
          </CheckRow>
        ))}
      </fieldset>
      {rule.kinds.includes("chat.command") ? (
        <label>
          Command
          <input value={rule.command} placeholder="ask" onChange={(event) => onChange({ ...rule, command: event.target.value })} />
          <span className="count">The word after !</span>
        </label>
      ) : null}
      {rule.kinds.includes("redeem") ? (
        <label>
          Reward title
          <input value={rule.rewardTitle} placeholder="Hydrate" onChange={(event) => onChange({ ...rule, rewardTitle: event.target.value })} />
          <span className="count">Reward name. Blank matches every reward.</span>
        </label>
      ) : null}
      {rule.kinds.some((kind) => kind === "cheer" || kind === "tip" || kind === "superchat" || kind === "supersticker") ? (
        <>
          <label>
            Minimum amount
            <input value={rule.minAmount} inputMode="numeric" placeholder="Blank for any amount" onChange={(event) => onChange({ ...rule, minAmount: event.target.value.replace(/[^\d]/g, "") })} />
            <span className="count">Blank matches any amount.</span>
          </label>
          <label>
            Currency
            <input value={rule.currency} placeholder="Dollars, Bits, or Any" onChange={(event) => onChange({ ...rule, currency: event.target.value.toUpperCase() })} />
          </label>
        </>
      ) : null}
      <label>
        Cooldown (seconds)
        <input value={rule.cooldownSeconds} inputMode="numeric" onChange={(event) => onChange({ ...rule, cooldownSeconds: event.target.value.replace(/[^\d]/g, "") })} />
        <span className="count">0 means no wait. The longest wait is 24 hours.</span>
      </label>
      <label>
        Per person (seconds)
        <input value={rule.userCooldownSeconds} inputMode="numeric" onChange={(event) => onChange({ ...rule, userCooldownSeconds: event.target.value.replace(/[^\d]/g, "") })} />
        <span className="count">0 means no extra wait for the same person.</span>
      </label>
      <CheckRow checked={rule.allowTest} onChange={(allowTest) => onChange({ ...rule, allowTest })}>
        Allow test to post in chat
      </CheckRow>
      <p className="count">Placeholders: {ACTION_PLACEHOLDERS}</p>
      {notices.map((note) => <p className="count" key={note}>{note}</p>)}
      {rule.steps.map((step, index) => (
        <StepEditor
          key={step.id}
          step={step}
          onError={onError}
          onChange={(next) => onChange({ ...rule, steps: rule.steps.map((item) => (item.id === step.id ? next : item)) })}
          onDelete={() => onChange({ ...rule, steps: rule.steps.filter((item) => item.id !== step.id) })}
          onUp={() => onChange({ ...rule, steps: move(rule.steps, index, -1) })}
          onDown={() => onChange({ ...rule, steps: move(rule.steps, index, 1) })}
          first={index === 0}
          last={index === rule.steps.length - 1}
        />
      ))}
      {rule.steps.length < 5 && (
        <label>
          Add a step
          <select
            value=""
            onChange={(event) => {
              const type = event.target.value;
              if (type === "chat" || type === "sound" || type === "alert" || type === "webhook" || type === "tts") {
                onChange({ ...rule, steps: [...rule.steps, emptyStep(type)] });
              }
            }}
          >
            <option value="">Choose</option>
            <option value="chat">Say in chat</option>
            <option value="sound">Play a sound</option>
            <option value="alert">Show on stream</option>
            <option value="tts">Read aloud</option>
            <option value="webhook">Send to a website</option>
          </select>
        </label>
      )}
      <p className={error ? "form-error" : "count"} aria-live="polite">{error || notice || "\u00a0"}</p>
      <div className="form-actions">
        <button className="primary" type="submit" disabled={busy}>Save</button>
        <button className="ghost" type="button" disabled={busy} onClick={onTest}>Test</button>
        <button className="ghost" type="button" disabled={busy} onClick={onDelete}>Delete</button>
      </div>
      <p className="count">
        Test plays the sound and the alert on the overlay now, with the name Test. Chat is a real post, and only when Allow test is on.
        {rule.steps.some((step) => step.type === "webhook") ? " A webhook test sends a real request. The answer is not posted in chat." : ""}
        {" "}Delete saves the list. Save also writes the order.
      </p>
    </form>
  );
}

function StepEditor({
  step,
  onChange,
  onError,
  onDelete,
  onUp,
  onDown,
  first,
  last,
}: {
  step: EditorStep;
  onChange: (step: EditorStep) => void;
  onError: (message: string) => void;
  onDelete: () => void;
  onUp: () => void;
  onDown: () => void;
  first: boolean;
  last: boolean;
}) {
  if (step.type === "preserved") {
    return (
      <fieldset>
        <legend>Kept step</legend>
        <p className="count">A step from this file is kept and is not edited here.</p>
        <button type="button" className="ghost" onClick={onDelete}>Remove step</button>
      </fieldset>
    );
  }
  const kind = clipKindOf(step.path);
  return (
    <fieldset>
      <legend>{step.type === "chat" ? "Chat" : step.type === "sound" ? "Sound" : step.type === "webhook" ? "Webhook" : step.type === "tts" ? "Read with TTS" : "Alert"}</legend>
      {step.type === "tts" && (
        <label>
          Spoken line
          <input value={step.text} onChange={(event) => onChange({ ...step, text: event.target.value })} />
          <span className="count">{"{text}"} is the viewer's redeem text. {"{user}"} is their name.</span>
        </label>
      )}
      {step.type === "chat" && (
        <label>
          Text
          <input value={step.text} onChange={(event) => onChange({ ...step, text: event.target.value })} />
        </label>
      )}
      {step.type === "chat" && (
        <fieldset>
          <legend>Post on</legend>
          <p className="count">Leave these off to post on the platform the event came from.</p>
          {(["twitch", "youtube", "kick"] as const).map((id) => (
            <CheckRow
              key={id}
              checked={step.platforms.includes(id)}
              onChange={(checked) => onChange({
                ...step,
                platforms: checked ? [...step.platforms, id] : step.platforms.filter((item) => item !== id),
              })}
            >
              {id === "twitch" ? "Twitch" : id === "youtube" ? "YouTube" : "Kick"}
            </CheckRow>
          ))}
        </fieldset>
      )}
      {step.type === "alert" && (
        <label>
          Title
          <input value={step.title} onChange={(event) => onChange({ ...step, title: event.target.value })} />
        </label>
      )}
      {(step.type === "sound" || step.type === "alert") && (
        <label>
          File
          <span className="file-row">
            <input value={step.path} placeholder={step.type === "sound" ? "Choose a sound" : "Choose a file"} onChange={(event) => onChange({ ...step, path: event.target.value })} />
            {allows(api()?.capabilities, "filePicker") ? (
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  void api()?.pickMediaFile(step.type === "sound" ? "sound" : "clip").then((file) => {
                    if (file) onChange({ ...step, path: file });
                  }).catch((err: unknown) => {
                    onError(plainIpcError(err, "Could not open a file."));
                  });
                }}
              >
                Browse
              </button>
            ) : null}
          </span>
          {step.type === "sound" ? (
            <span className="count">Plays on the alert overlay. The message sound is separate and is not used.</span>
          ) : (
            <span className="count">Audio, image, or video. Leave this blank for a title only. Images stay centered. Position controls are for video.</span>
          )}
        </label>
      )}
      {(step.type === "sound" || (step.type === "alert" && kind !== "image" && Boolean(step.path))) && (
        <SliderField label={`Volume ${step.volume}`} min={0} max={100} value={String(step.volume)} showValue={false} onDraft={(next) => onChange({ ...step, volume: Number(next) })} />
      )}
      {step.type === "alert" && (
        <label>
          Max seconds
          <input value={step.seconds} inputMode="numeric" placeholder="5" onChange={(event) => onChange({ ...step, seconds: event.target.value.replace(/[^\d]/g, "") })} />
          <span className="count">Whole seconds from 1 to 30. Blank uses 5.</span>
        </label>
      )}
      {step.type === "alert" && kind === "video" && (
        <PlacementControls placement={step.placement} onChange={(placement) => onChange({ ...step, placement })} />
      )}
      {step.type === "webhook" && (
        <>
          <label>
            Address
            <input value={step.url} placeholder="https://example.com/hook" onChange={(event) => onChange({ ...step, url: event.target.value })} />
            <span className="count">https on a public address. http is only for this machine. {brand.displayName} waits 5 seconds, then moves on.</span>
          </label>
          <label>
            Method
            <select value={step.method} onChange={(event) => onChange({ ...step, method: event.target.value as EditorStep["method"] })}>
              <option value="GET">GET</option>
              <option value="POST">POST</option>
              <option value="PUT">PUT</option>
              <option value="PATCH">PATCH</option>
            </select>
          </label>
          {step.method !== "GET" && (
            <label>
              Body
              <textarea value={step.body} rows={3} placeholder="Leave blank to send the event" onChange={(event) => onChange({ ...step, body: event.target.value })} />
              <span className="count">Optional. Placeholders: {ACTION_PLACEHOLDERS}. A blank body sends the event fields. The answer is not posted in chat.</span>
            </label>
          )}
        </>
      )}
      <div className="form-actions">
        <button type="button" className="ghost" disabled={first} onClick={onUp}>Up</button>
        <button type="button" className="ghost" disabled={last} onClick={onDown}>Down</button>
        <button type="button" className="ghost" onClick={onDelete}>Remove step</button>
      </div>
    </fieldset>
  );
}

function move<T>(items: T[], index: number, delta: number): T[] {
  const next = items.slice();
  const target = index + delta;
  const current = next[index];
  const swap = next[target];
  if (!current || !swap || target < 0 || target >= next.length) return items;
  next[index] = swap;
  next[target] = current;
  return next;
}

function botFacts(snap: BotSnapshot): ActionBotFacts {
  return {
    linked: true,
    platforms: snap.platforms.map((item) => ({ id: item.id, account: item.account, accountMode: item.accountMode })),
    thanks: snap.thanks,
    commands: snap.commands.map((item) => ({ name: item.name, enabled: item.enabled, aliases: item.aliases })),
  };
}
