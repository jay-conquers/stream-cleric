import { useState } from "react";
import {
  askActivityOutcomeLabel,
  askAudioOnlyNote,
  shortenAskQuestion,
  type AskScreen,
} from "../../shared/ask-desk";

/**
 * The dashboard's recent-Ask feed. It reads the in-process outcomes the Ask
 * service already keeps (spoken, posted, rejected + reason) and shows the
 * question, the persona, and what happened. Newest first, bounded by the
 * service's ring. Nothing here reads ask-logs or reaches the network.
 */
export function AskActivityPanel({ screen, now }: { screen: AskScreen | null; now?: number }) {
  const [initialNow] = useState(() => Date.now());
  const current = now ?? initialNow;
  const activity = screen?.activity ?? [];
  const note = askAudioOnlyNote(screen);
  return (
    <section className="dash-panel" data-testid="dashboard-ask-activity">
      <div className="dash-panel-head">
        <h3>Recent Ask</h3>
        <span className="private-tag">Private</span>
      </div>
      {activity.length === 0 ? (
        <p className="mod-attention-note">No Ask questions yet this session.</p>
      ) : (
        <ol className="ask-activity-list" data-testid="ask-activity-list">
          {activity.map((entry) => (
            <li key={entry.id} className={`ask-activity is-${entry.outcome}`} data-testid={`ask-activity-${entry.outcome}`}>
              <span className="ask-activity-time">{relativeTime(entry.at, current)}</span>
              <span className="ask-activity-question">{shortenAskQuestion(entry.question)}</span>
              <span className="ask-activity-persona">{entry.persona || "Ask"}</span>
              <span className="ask-activity-outcome">{askActivityOutcomeLabel(entry)}</span>
            </li>
          ))}
        </ol>
      )}
      {note ? <p className="mod-attention-note" data-testid="ask-audio-only-note">{note}</p> : null}
    </section>
  );
}

function relativeTime(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
