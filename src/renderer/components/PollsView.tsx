import { useEffect, useState, type ReactNode } from "react";
import { POLL_GRAPH_LABELS, POLL_GRAPH_STYLES, type PollGraphStyle } from "../../shared/poll-graph";
import {
  POLL_MAX_OPTIONS,
  POLL_PRESETS,
  countdownLabel,
  durationLabel,
  letterOf,
  resultSentence,
  type PollScreen,
  type PollView,
} from "../../shared/polls";
import { CheckRow } from "./CheckRow";

export interface PollDraftInput {
  question: string;
  options: string[];
  durationSec: number;
}

export function PollsView({
  screen,
  now,
  onStart,
  onEnd,
  onCancel,
  onAnnounce,
  onShowGraph,
  onGraphStyle,
  onRerun,
}: {
  screen: PollScreen | null;
  /** Fixed clock for a test. The page ticks on its own when this is omitted. */
  now?: number;
  onStart: (draft: PollDraftInput) => Promise<void>;
  onEnd: () => Promise<void>;
  onCancel: () => Promise<void>;
  onAnnounce: (on: boolean) => Promise<void>;
  onShowGraph: (on: boolean) => Promise<void>;
  onGraphStyle: (style: PollGraphStyle) => Promise<void>;
  onRerun: (id: string) => Promise<void>;
}) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState(["", ""]);
  const [seconds, setSeconds] = useState("60");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const active = screen?.active ?? null;
  const running = active?.status === "running";

  useEffect(() => {
    if (now !== undefined || !running) return;
    const timer = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [now, running, active?.id]);

  const shownNow = now ?? clock;

  async function run(task: () => Promise<void>): Promise<void> {
    setError("");
    setBusy(true);
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  function start(): void {
    const durationSec = Number(seconds);
    void run(() => onStart({ question, options, durationSec }));
  }

  function runAgain(id: string): void {
    const past = screen?.history.find((item) => item.id === id);
    if (past) {
      setQuestion(past.question);
      setOptions([...past.options]);
      setSeconds(String(past.durationSec));
    }
    void run(() => onRerun(id));
  }

  return (
    <section className="polls" data-testid="polls">
      <header>
        <h2>Polls</h2>
        <p className="form-note">
          Viewers vote in Twitch, YouTube, and Kick chat by typing !a, !b, and so on. One vote per person. Typing another option changes their vote. Only one poll runs at a time.
        </p>
      </header>

      {error ? <p className="banner" data-testid="poll-error">{error}</p> : null}
      {screen?.announceNote ? <p className="form-note" data-testid="poll-announce-note">{screen.announceNote}</p> : null}

      {active ? (
        <LivePoll
          poll={active}
          now={shownNow}
          busy={busy}
          screen={screen}
          onEnd={() => void run(onEnd)}
          onCancel={() => void run(onCancel)}
          onShowGraph={(on) => void run(() => onShowGraph(on))}
          onGraphStyle={(style) => void run(() => onGraphStyle(style))}
        />
      ) : null}

      <label>
        Question
        <input
          data-testid="poll-question"
          value={question}
          maxLength={140}
          disabled={busy || running}
          onChange={(event) => setQuestion(event.target.value)}
        />
      </label>
      <div className="poll-options">
        {options.map((option, index) => (
          <div className="poll-option" key={index}>
            <span className="poll-letter">{letterOf(index)}</span>
            <input
              data-testid={`poll-option-${index}`}
              aria-label={`Option ${letterOf(index)}`}
              value={option}
              maxLength={80}
              disabled={busy || running}
              onChange={(event) => {
                const next = [...options];
                next[index] = event.target.value;
                setOptions(next);
              }}
            />
            {options.length > 2 ? (
              <button
                type="button"
                className="ghost"
                data-testid={`poll-remove-${index}`}
                disabled={busy || running}
                onClick={() => setOptions(options.filter((_, item) => item !== index))}
              >
                Remove
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {options.length < POLL_MAX_OPTIONS ? (
        <button
          type="button"
          className="ghost"
          data-testid="poll-add-option"
          disabled={busy || running}
          onClick={() => setOptions([...options, ""])}
        >
          Add option
        </button>
      ) : null}
      <div className="poll-presets" data-testid="poll-presets">
        {POLL_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className={Number(seconds) === preset ? "primary" : "ghost"}
            data-testid={`poll-preset-${preset}`}
            aria-pressed={Number(seconds) === preset}
            disabled={busy || running}
            onClick={() => setSeconds(String(preset))}
          >
            {durationLabel(preset)}
          </button>
        ))}
      </div>
      <label>
        Seconds
        <input
          data-testid="poll-seconds"
          inputMode="numeric"
          value={seconds}
          disabled={busy || running}
          onChange={(event) => setSeconds(event.target.value.replace(/[^\d]/g, "").slice(0, 5))}
        />
      </label>
      <p className="form-note">5 seconds to 60 minutes. 30 seconds, 1 minute, 2 minutes, and 5 minutes are the quick choices.</p>
      <CheckRow
        id="poll-announce"
        checked={screen?.announce !== false}
        disabled={busy || !screen}
        onChange={(on) => void run(() => onAnnounce(on))}
      >
        Announce in chat
      </CheckRow>
      <p className="form-note">On by default. The bot account posts one message when the poll starts and one when it ends, when a bot account is connected.</p>
      {active ? (
        <div className="poll-actions">
          <button type="button" className="primary" data-testid="poll-start" disabled={busy || running || !screen} onClick={start}>
            Start
          </button>
        </div>
      ) : (
        <GraphControls screen={screen} busy={busy} onShowGraph={(on) => void run(() => onShowGraph(on))} onGraphStyle={(style) => void run(() => onGraphStyle(style))}>
          <button type="button" className="primary" data-testid="poll-start" disabled={busy || running || !screen} onClick={start}>
            Start
          </button>
        </GraphControls>
      )}

      {screen && screen.history.length > 0 ? (
        <div className="poll-history" data-testid="poll-history">
          <h3>Recent polls</h3>
          {screen.history.map((item) => (
            <div className="poll-history-row" key={item.id}>
              <div>
                <p>{item.question}</p>
                <p className="form-note">{historyLine(item)}</p>
              </div>
              <button type="button" className="ghost" data-testid={`poll-rerun-${item.id}`} disabled={busy || running} onClick={() => runAgain(item.id)}>
                Run again
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function LivePoll({
  poll,
  now,
  busy,
  screen,
  onEnd,
  onCancel,
  onShowGraph,
  onGraphStyle,
}: {
  poll: PollView;
  now: number;
  busy: boolean;
  screen: PollScreen | null;
  onEnd: () => void;
  onCancel: () => void;
  onShowGraph: (on: boolean) => void;
  onGraphStyle: (style: PollGraphStyle) => void;
}) {
  return (
    <div className="poll-live" data-testid="poll-live">
      <p data-testid="poll-live-question">{poll.question}</p>
      {poll.status === "running" ? (
        <p data-testid="poll-countdown">{countdownLabel(poll.endsAt, now)} left</p>
      ) : (
        <p data-testid="poll-result">{resultSentence(poll)}</p>
      )}
      {poll.options.map((option) => (
        <div className="poll-row" key={option.letter} data-testid={`poll-count-${option.letter}`}>
          <span className="poll-letter">{option.letter}</span>
          <span>{option.text}</span>
          <span className={option.leading ? "poll-track leading" : "poll-track"} aria-hidden="true">
            <span style={{ width: `${option.percent}%` }} />
          </span>
          <span>{option.votes} · {option.percent}%</span>
        </div>
      ))}
      <p className="form-note">{poll.total === 1 ? "1 vote" : `${poll.total} votes`}</p>
      <GraphControls screen={screen} busy={busy} onShowGraph={onShowGraph} onGraphStyle={onGraphStyle}>
        {poll.status === "running" ? (
          <>
            <button type="button" className="primary" data-testid="poll-end" disabled={busy} onClick={onEnd}>End poll</button>
            <button type="button" className="ghost" data-testid="poll-cancel" disabled={busy} onClick={onCancel}>Cancel</button>
          </>
        ) : null}
      </GraphControls>
      {poll.status === "running" ? (
        <p className="form-note">End poll closes voting and shows the winner. Cancel discards it and does not announce a winner.</p>
      ) : poll.status === "ended" ? (
        <p className="form-note">With the graph on, the overlay keeps the winner up for a few seconds, then hides it.</p>
      ) : null}
    </div>
  );
}

function GraphControls({
  screen,
  busy,
  onShowGraph,
  onGraphStyle,
  children,
}: {
  screen: PollScreen | null;
  busy: boolean;
  onShowGraph: (on: boolean) => void;
  onGraphStyle: (style: PollGraphStyle) => void;
  children?: ReactNode;
}) {
  const style = screen?.graphStyle ?? "horizontal";
  const shown = screen?.showGraph !== false;
  return (
    <div className="poll-graph" data-testid="poll-graph">
      <div className="poll-actions">
        <CheckRow
          id="poll-show-graph"
          checked={shown}
          disabled={busy || !screen}
          onChange={onShowGraph}
        >
          Show real-time graph
        </CheckRow>
        <div className="poll-presets" role="group" aria-label="Graph style" data-testid="poll-graph-style">
          {POLL_GRAPH_STYLES.map((item) => (
            <button
              key={item}
              type="button"
              className={style === item ? "primary" : "ghost"}
              data-testid={`poll-style-${item}`}
              aria-pressed={style === item}
              disabled={busy || !screen || !shown}
              onClick={() => onGraphStyle(item)}
            >
              {POLL_GRAPH_LABELS[item]}
            </button>
          ))}
        </div>
        {children}
      </div>
      <p className="form-note">Starts on. Horizontal bars, vertical bars, or a pie chart. The overlay follows the votes, keeps the winner up for a few seconds, then hides. Uncheck it to hide the graph, including while a poll is running.</p>
    </div>
  );
}

function historyLine(item: PollScreen["history"][number]): string {
  if (item.status === "cancelled") return "Cancelled.";
  if (item.winnerLetters.length === 0 || item.total === 0) return "No votes.";
  if (item.winnerLetters.length > 1) return `Tie: ${item.winnerLetters.join(" and ")}`;
  const index = item.winnerLetters[0] ? item.winnerLetters[0].charCodeAt(0) - 65 : -1;
  const text = item.options[index] ?? "";
  const votes = item.counts[index] ?? 0;
  return `${item.winnerLetters[0]} ${text} · ${votes}`;
}
