import { useEffect, useState } from "react";
import { formatDuration } from "../../shared/dashboard";
import { plainIpcError } from "../../shared/ipc-error";
import { resultSentence, type PollDraft, type PollScreen } from "../../shared/polls";

const DURATIONS = [
  { sec: 60, label: "1 min" },
  { sec: 300, label: "5 min" },
  { sec: 600, label: "10 min" },
] as const;

const MAX_OPTIONS = 4;

/**
 * The dashboard's quick poll: a compact launcher over the desk's existing
 * poll engine, not a second one. Question, a few options, 1/5/10 minutes.
 * Viewers vote in chat with the engine's letter commands (!a, !b, …), so
 * the same poll runs on every platform at once. Starting a quick poll
 * turns the engine's chat announcements on if they were off, so the
 * question and the winner are posted to chat; the full Polls page remains
 * the place for presets, history and the overlay graph.
 */
export function QuickPollPanel({
  polls,
  onStart,
  onEnd,
  onCancel,
  onAnnounce,
  onOpenPolls,
}: {
  polls: PollScreen | null;
  onStart: (draft: PollDraft) => Promise<void>;
  onEnd: () => Promise<void>;
  onCancel: () => Promise<void>;
  onAnnounce: (on: boolean) => Promise<void>;
  onOpenPolls: () => void;
}) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [durationSec, setDurationSec] = useState<number>(300);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const active = polls?.active ?? null;
  const running = active?.status === "running";

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const cleaned = options.map((option) => option.trim()).filter(Boolean);
  const canStart = question.trim().length > 0 && cleaned.length >= 2 && !busy;

  async function start(): Promise<void> {
    if (!canStart) return;
    setBusy(true);
    setError("");
    /**
     * Starting turns chat announcements on first (the panel copy promises
     * the question is posted). That flip is persisted immediately, so if
     * the start then fails, the streamer's saved announce choice must be
     * restored — otherwise a failed start silently leaves announcements
     * on for the next poll. The restore only runs when this start is the
     * one that turned announcements on: a start that found them already
     * on must never turn them off. While the poll screen has not loaded
     * yet (`polls` is null) the prior value is unknown, so announcements
     * are still turned on to keep the copy's promise, but there is no
     * known value to restore.
     */
    const turnedAnnounceOn = polls !== null && !polls.announce;
    try {
      if (!polls?.announce) await onAnnounce(true);
      await onStart({ question: question.trim(), options: cleaned, durationSec });
      setShowForm(false);
    } catch (err) {
      if (turnedAnnounceOn) {
        try {
          await onAnnounce(false);
        } catch {
          // The start error is the one the streamer needs; a failed
          // restore leaves announcements on, which the Polls page shows.
        }
      }
      setError(plainIpcError(err, "Could not start the poll."));
    } finally {
      setBusy(false);
    }
  }

  async function run(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(plainIpcError(err, "That poll change did not finish."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="dash-panel quick-poll" data-testid="dashboard-quick-poll">
      <div className="dash-panel-head">
        <h3>Quick poll</h3>
        <button type="button" className="ghost" onClick={onOpenPolls}>
          Open Polls
        </button>
      </div>

      {running && active ? (
        <div className="poll-live">
          <p className="poll-question">{active.question}</p>
          <p className="dashboard-note">
            {active.total} vote{active.total === 1 ? "" : "s"} · {formatDuration(Math.max(0, active.endsAt - now))} left · viewers vote with{" "}
            {active.options.map((option) => `!${option.letter.toLowerCase()}`).join(", ")}
          </p>
          <ul className="poll-bars">
            {active.options.map((option) => (
              <li key={option.letter}>
                <span className="poll-option-label">
                  {option.letter}. {option.text}
                </span>
                <span className="poll-bar-track">
                  <span className="poll-bar-fill" style={{ width: `${option.percent}%` }} />
                </span>
                <span className="poll-option-votes">
                  {option.votes} · {option.percent}%
                </span>
              </li>
            ))}
          </ul>
          <div className="form-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void run(onEnd)}>
              End poll
            </button>
            <button type="button" className="ghost" disabled={busy} onClick={() => void run(onCancel)}>
              Cancel
            </button>
          </div>
        </div>
      ) : active && !showForm ? (
        <div className="poll-result">
          <p className="poll-question">{active.question}</p>
          <p className="dashboard-note" role="status">
            {active.status === "cancelled" ? "Poll cancelled." : resultSentence(active)}
          </p>
          <ul className="poll-bars">
            {active.options.map((option) => (
              <li key={option.letter}>
                <span className="poll-option-label">
                  {option.letter}. {option.text}
                </span>
                <span className="poll-bar-track">
                  <span className="poll-bar-fill" style={{ width: `${option.percent}%` }} />
                </span>
                <span className="poll-option-votes">
                  {option.votes} · {option.percent}%
                </span>
              </li>
            ))}
          </ul>
          <div className="form-actions">
            <button type="button" className="ghost" onClick={() => setShowForm(true)}>
              Start a new poll
            </button>
          </div>
        </div>
      ) : (
        <form
          className="poll-form"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <label>
            Question
            <input value={question} maxLength={120} placeholder="What should we play next?" onChange={(event) => setQuestion(event.target.value)} />
          </label>
          {options.map((option, index) => (
            <label key={index}>
              Option {String.fromCharCode(65 + index)}
              <input
                value={option}
                maxLength={40}
                onChange={(event) => setOptions((current) => current.map((value, at) => (at === index ? event.target.value : value)))}
              />
            </label>
          ))}
          <div className="poll-form-row">
            {options.length < MAX_OPTIONS ? (
              <button type="button" className="ghost" onClick={() => setOptions((current) => [...current, ""])}>
                Add option
              </button>
            ) : null}
            <fieldset className="poll-durations">
              <legend className="sr">Duration</legend>
              {DURATIONS.map((choice) => (
                <button
                  key={choice.sec}
                  type="button"
                  className={durationSec === choice.sec ? "ghost on" : "ghost"}
                  aria-pressed={durationSec === choice.sec}
                  onClick={() => setDurationSec(choice.sec)}
                >
                  {choice.label}
                </button>
              ))}
            </fieldset>
          </div>
          <p className="form-note">Viewers vote in chat with !a, !b, … — one poll for every platform. The winner is announced in chat.</p>
          <div className="form-actions">
            <button type="submit" className="primary" disabled={!canStart}>
              {busy ? "Starting" : "Start poll"}
            </button>
          </div>
        </form>
      )}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
