import { useEffect, useState } from "react";
import { brand } from "../../shared/brand";
import { MAX_SOUND_FILES } from "../../shared/redeems";
import { overlayLinks } from "../../shared/overlay-address";
import { formatMinutes, gapText, parseMinutes, type SoundTimerInput, type SoundTimersSnapshot, type SoundTimerView } from "../../shared/sound-timers";
import { allows, api } from "../api";
import { CheckRow } from "./CheckRow";

export function SoundTimersView({
  state,
  onChange,
}: {
  state: SoundTimersSnapshot | null;
  onChange: (state: SoundTimersSnapshot) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (!state) {
    return (
      <section className="sound-timers" data-testid="sound-timers">
        <h2>Background sounds</h2>
        <p className="count">Loading sound timers…</p>
      </section>
    );
  }
  const shownId = state.timers.some((timer) => timer.id === selected) ? selected : state.timers[0]?.id ?? null;
  const current = shownId ? state.timers.find((timer) => timer.id === shownId) ?? null : null;
  return (
    <section className="sound-timers" data-testid="sound-timers">
      <header className="redeem-bar">
        <div>
          <h2>Background sounds</h2>
          <p className={state.live ? "live-pill on" : "live-pill"} data-testid="sound-timer-live">
            {state.live ? "Live" : "Not live"}
          </p>
          <p className="form-note">
            {state.live
              ? "Each timer that is on waits out its delay, then a random wait, then plays. Nothing plays the moment you go live."
              : "Timers are paused. A wait that was already running is canceled and will not play. They start again at the delay the next time a channel is confirmed live."}
          </p>
          <p className="form-note">Sound timers run only while Twitch, YouTube, or Kick is confirmed live. If that status is still unknown, nothing plays.</p>
        </div>
      </header>
      {state.refused && state.message ? (
        <div className="banner" data-testid="sound-timer-refused">
          <p>{state.message}</p>
        </div>
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
      <AudioControls state={state} onChange={onChange} onError={setError} />
      <OverlayNote url={state.overlayUrl} count={state.overlayCount} />
      <div className="redeem-grid">
        <div className="reward-column">
          <ul className="reward-list" data-testid="sound-timer-list">
            {state.timers.map((timer) => (
              <li key={timer.id}>
                <button
                  type="button"
                  className={current?.id === timer.id ? "reward on" : "reward"}
                  onClick={() => {
                    setSelected(timer.id);
                    setError("");
                  }}
                >
                  <strong>{timer.name}</strong>
                  <span>{timer.enabled ? "On" : "Off"} · {gapText(timer.delayMs, timer.minMs, timer.maxMs)}</span>
                  {!timer.playable ? <span>No file on disk</span> : null}
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="primary"
            data-testid="add-sound-timer"
            disabled={state.refused}
            onClick={() => {
              void run(setError, async () => {
                const saved = await api()!.saveSoundTimer({
                  name: "Timer",
                  enabled: true,
                  filePaths: [],
                  delayMinutes: 5,
                  minMinutes: 1,
                  maxMinutes: 5,
                });
                onChange(saved);
                const added = saved.timers[saved.timers.length - 1];
                if (added) setSelected(added.id);
              });
            }}
          >
            Add timer
          </button>
        </div>
        {current ? (
          <TimerEditor
            key={current.id}
            timer={current}
            onChange={onChange}
            onError={setError}
            onRemove={() => {
              setSelected(null);
            }}
          />
        ) : (
          <p className="form-note">Add a timer, then give it a name, sounds, a delay, and a random wait.</p>
        )}
      </div>
    </section>
  );
}

function AudioControls({
  state,
  onChange,
  onError,
}: {
  state: SoundTimersSnapshot;
  onChange: (state: SoundTimersSnapshot) => void;
  onError: (message: string) => void;
}) {
  const [volume, setVolume] = useState(Math.round(state.volume * 100));
  useEffect(() => {
    setVolume(Math.round(state.volume * 100));
  }, [state.volume]);
  const saveVolume = (next: number): void => {
    if (!Number.isFinite(next) || Math.round(state.volume * 100) === next) return;
    void run(onError, async () => {
      onChange(await api()!.saveSoundTimerAudio({ volume: next / 100 }));
    });
  };
  return (
    <div className="reward-editor" data-testid="sound-timer-audio">
      <label>
        Volume {volume}
        <input
          type="range"
          min={0}
          max={100}
          data-testid="sound-timer-volume"
          value={volume}
          disabled={state.refused}
          onChange={(event) => setVolume(Number(event.target.value))}
          onPointerUp={(event) => saveVolume(Number(event.currentTarget.value))}
          onKeyUp={(event) => saveVolume(Number(event.currentTarget.value))}
          onBlur={(event) => saveVolume(Number(event.currentTarget.value))}
        />
      </label>
      <p className="form-note">This volume is only for Sound Timers. Redeem alerts, speech, and the chat chime keep their own levels.</p>
    </div>
  );
}

function OverlayNote({ url, count }: { url: string; count: number }) {
  const links = overlayLinks(url);
  return (
    <div data-testid="sound-timer-overlay">
      <p className="form-note">
        A live timer plays through the one OBS browser source at /overlay, at the volume above. /overlay/alerts still plays it if that source is already in OBS. Test plays here in {brand.displayName} at that same volume, and does not also play on the overlay. OBS keeps that source's fader.
      </p>
      <p className="count">
        Overlay: <code>{links.combined}</code>
      </p>
      <p className="count">
        Alerts only: <code data-testid="sound-timer-url">{links.alerts}</code>
      </p>
      {count === 0 ? <p className="form-note">That source is not connected, so a live sound is not heard in OBS. Test still plays here.</p> : null}
    </div>
  );
}

function TimerEditor({
  timer,
  onChange,
  onError,
  onRemove,
}: {
  timer: SoundTimerView;
  onChange: (state: SoundTimersSnapshot) => void;
  onError: (message: string) => void;
  onRemove: () => void;
}) {
  const [name, setName] = useState(timer.name);
  const [enabled, setEnabled] = useState(timer.enabled);
  const [paths, setPaths] = useState(timer.files.length > 0 ? timer.files.map((file) => file.path) : [""]);
  const [delay, setDelay] = useState(formatMinutes(timer.delayMs));
  const [minWait, setMinWait] = useState(formatMinutes(timer.minMs));
  const [maxWait, setMaxWait] = useState(formatMinutes(timer.maxMs));
  const delayMs = parseMinutes(delay);
  const minMs = parseMinutes(minWait);
  const maxMs = parseMinutes(maxWait);
  const issue = delayMs === null || minMs === null || maxMs === null
    ? "Use zero or a positive number of minutes, up to 24 hours. 0.5 is 30 seconds."
    : minMs > maxMs
      ? "Minimum random wait is longer than the maximum."
      : "";
  const named = paths.map((file) => file.trim()).filter(Boolean);
  const knownMissing = named.length > 0 && named.every((file) => timer.files.some((saved) => saved.path === file && !saved.exists));
  return (
    <form
      className="reward-editor"
      data-testid="sound-timer-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (issue) {
          onError(issue);
          return;
        }
        void run(onError, async () => {
          onChange(await api()!.saveSoundTimer(inputFrom(timer.id, name, enabled, paths, delay, minWait, maxWait)));
        });
      }}
    >
      <label>
        Name
        <input value={name} maxLength={80} aria-label="Timer name" onChange={(event) => setName(event.target.value)} />
      </label>
      <CheckRow
        id={`sound-timer-on-${timer.id}`}
        checked={enabled}
        onChange={(next) => {
          setEnabled(next);
          if (issue) return;
          void run(onError, async () => {
            onChange(await api()!.saveSoundTimer(inputFrom(timer.id, name, next, paths, delay, minWait, maxWait)));
          });
        }}
      >
        On
      </CheckRow>
      <div className="sound-files" data-testid="sound-timer-files">
        <span>Sounds</span>
        <p className="form-note">Each play picks one of these at random. A missing file is skipped.</p>
        {paths.map((file, index) => {
          const saved = timer.files.find((item) => item.path === file.trim());
          const missing = Boolean(file.trim() && saved && !saved.exists);
          return (
            <span className="file-row" key={index}>
              <input
                value={file}
                aria-label={`Sound ${index + 1}`}
                placeholder="Choose a sound"
                onChange={(event) => {
                  const next = paths.slice();
                  next[index] = event.target.value;
                  setPaths(next);
                }}
              />
              {allows(api()?.capabilities, "filePicker") ? (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    void api()
                      ?.pickMediaFile("sound")
                      .then((picked) => {
                        if (!picked) return;
                        const next = paths.slice();
                        next[index] = picked;
                        setPaths(next);
                      })
                      .catch((err: unknown) => onError(err instanceof Error ? err.message : "Could not open a file."));
                  }}
                >
                  Browse
                </button>
              ) : null}
              {missing ? <span className="form-error">Not on disk</span> : null}
              {paths.length > 1 ? (
                <button
                  type="button"
                  className="ghost"
                  aria-label={`Remove sound ${index + 1}`}
                  onClick={() => setPaths(paths.filter((_, item) => item !== index))}
                >
                  Remove
                </button>
              ) : null}
            </span>
          );
        })}
        <div className="sound-file-actions">
          <button
            type="button"
            className="ghost"
            data-testid="add-sound"
            disabled={paths.length >= MAX_SOUND_FILES}
            onClick={() => setPaths([...paths, ""])}
          >
            Add sound
          </button>
        </div>
        {!timer.playable || knownMissing ? (
          <p className="form-error" data-testid="sound-timer-unplayable">None of these files are on disk, so this timer will not play.</p>
        ) : null}
      </div>
      <div className="timer-times">
        <label>
          Delay after a sound (minutes)
          <input value={delay} inputMode="decimal" aria-label="Delay minutes" onChange={(event) => setDelay(event.target.value)} />
        </label>
        <label>
          Random wait minimum (minutes)
          <input value={minWait} inputMode="decimal" aria-label="Minimum minutes" onChange={(event) => setMinWait(event.target.value)} />
        </label>
        <label>
          Random wait maximum (minutes)
          <input value={maxWait} inputMode="decimal" aria-label="Maximum minutes" onChange={(event) => setMaxWait(event.target.value)} />
        </label>
      </div>
      <p className="form-note">0.5 is 30 seconds. A 5 minute delay and a random wait of 1 to 5 minutes puts sounds 6 to 10 minutes apart.</p>
      {issue ? <p className="form-error">{issue}</p> : <p className="form-note">{gapText(delayMs ?? 0, minMs ?? 0, maxMs ?? 0)}</p>}
      <div className="form-actions">
        <button className="primary" type="submit" data-testid="save-sound-timer">Save</button>
        <button
          className="ghost"
          type="button"
          data-testid="test-sound-timer"
          onClick={() => {
            if (issue) {
              onError(issue);
              return;
            }
            void run(onError, async () => {
              const saved = await api()!.saveSoundTimer(inputFrom(timer.id, name, enabled, paths, delay, minWait, maxWait));
              onChange(saved);
              await api()!.testSoundTimer(timer.id);
            });
          }}
        >
          Test
        </button>
        <button
          className="danger"
          type="button"
          onClick={() => {
            if (!window.confirm(`Remove “${timer.name}”?`)) return;
            void run(onError, async () => {
              onChange(await api()!.deleteSoundTimer(timer.id));
              onRemove();
            });
          }}
        >
          Remove
        </button>
      </div>
    </form>
  );
}

function inputFrom(id: string, name: string, enabled: boolean, paths: string[], delay: string, minWait: string, maxWait: string): SoundTimerInput {
  return {
    id,
    name,
    enabled,
    filePaths: paths,
    delayMinutes: delay.trim(),
    minMinutes: minWait.trim(),
    maxMinutes: maxWait.trim(),
  };
}

async function run(onError: (message: string) => void, action: () => Promise<void>): Promise<void> {
  try {
    onError("");
    await action();
  } catch (err) {
    onError(err instanceof Error ? err.message : "Could not save that sound.");
  }
}
