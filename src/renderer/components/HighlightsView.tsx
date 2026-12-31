import { useCallback, useEffect, useRef, useState } from "react";
import type { CompilationStartInput, HighlightsAgentStep, HighlightsBrain, HighlightsConnectionSummary, HighlightsExportResult, HighlightsModelLink, HighlightsPatch, HighlightsRunView, HighlightsSessionRow, HighlightsSessionsListing, HighlightsSettings, HighlightsSourceFile, HighlightsSourceListing, TranscriptionSetupState } from "../../shared/highlights";
import { HIGHLIGHTS_AI_PREFERENCES_MAX, HIGHLIGHTS_AUTO_DELETE_RETENTION_MAX, HIGHLIGHTS_BRAIN_LABELS, HIGHLIGHTS_LEAD_IN_SKIP_MAX, HIGHLIGHTS_TARGET_DURATION_MAX, HIGHLIGHT_HEARTBEAT_STALE_MS, HIGHLIGHT_STEP_LABELS, highlightsBrainFor, highlightsObsNotice } from "../../shared/highlights";
import type { ObsConnectionPublic } from "../../shared/obs-connection";
import {
  candidateBadges,
  formatCandidateRange,
  formatClock,
  formatDuration,
  candidateRejectionKey,
  type HighlightsCandidateGroup,
  type HighlightsCandidateView,
  type HighlightsCandidatesView,
} from "../../shared/highlights-candidates";
import type { PoolCollection, PoolEntryCantripState, PoolEntryState, PoolMaterial, PoolRunState } from "../../shared/highlights-pool";
import { POOL_SHELF_LABELS, poolQuotaLine } from "../../shared/cantrip-pool";
import { normalizeSourceKey } from "../../shared/highlights-source-key";
import {
  nudgePick,
  pickIndexForCandidate,
  reorderPick,
  toggleCandidate,
  type HighlightPick,
  type HighlightsSelection,
} from "../../shared/highlights-selection";
import { emptyProposal, type HighlightsProposal } from "../../shared/highlights-proposal";
import { decideHighlightsPicking } from "../../shared/highlights-picking";
import type { HighlightsAwaiting } from "../../shared/highlights-awaiting";
import type { HighlightsReviewView } from "../../shared/highlights-review";
import { plainIpcError } from "../../shared/ipc-error";
import { HOSTED_STAGE_LABELS, type CantripStatus, type HostedConvertPreview, type HostedQuoteView } from "../../shared/cantrip";
import { api } from "../api";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";

const STATUS_LABELS: Record<HighlightsRunView["status"], string> = {
  running: "Running",
  success: "Done",
  partial: "Partial",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
};

const FINISHED = new Set<HighlightsRunView["status"]>(["success", "partial"]);

/** The recordings list opens on the newest few files; the rest stay one click away. */
const RECENT_RECORDINGS = 5;

function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function formatSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${bytes} B`;
}

/** The sweep's rule in plain words, for the run card (#444). */
function cleanupRuleLabel(rule: "intermediates" | "source"): string {
  return rule === "intermediates" ? "preview cleanup" : "source recording";
}

function formatWhen(at: number): string {
  try {
    return new Date(at).toLocaleString();
  } catch {
    return "";
  }
}

/** `H:MM` for the picker footer's footage estimate. */
function formatFootage(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 3600)}:${String(Math.floor((whole % 3600) / 60)).padStart(2, "0")}`;
}

/** A source kind's plain label. */
function sourceKindLabel(kind: "file" | "twitch-vod" | "multi"): string {
  if (kind === "file") return "Recording";
  if (kind === "twitch-vod") return "Past stream";
  return "Compilation";
}

/** The over/under line against a soft target. Nothing ever refuses a pick for length. */
function targetLine(pickedSec: number, targetMinutes: number): string {
  if (targetMinutes <= 0) return "No target set.";
  const targetSec = targetMinutes * 60;
  const diff = pickedSec - targetSec;
  if (Math.abs(diff) < 30) return `On target (${targetMinutes} min).`;
  return diff > 0
    ? `${formatDuration(diff)} over the ${targetMinutes} min target.`
    : `${formatDuration(-diff)} under the ${targetMinutes} min target.`;
}

function bytesToDataUrl(thumbnail: { mime: string; bytes: Uint8Array }): string {
  const bytes = thumbnail.bytes instanceof Uint8Array ? thumbnail.bytes : new Uint8Array(thumbnail.bytes);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return `data:${thumbnail.mime};base64,${btoa(binary)}`;
}

interface ResolvedModelTarget {
  connection: HighlightsConnectionSummary | null;
  /** The feature's model name, or the connection's own model when the field is empty. */
  model: string;
}

/** The shared/default connection is the first one Ask would use. A stale id follows that default. */
function resolveModelTarget(connections: readonly HighlightsConnectionSummary[], link: HighlightsModelLink): ResolvedModelTarget {
  const connection = connections.find((item) => item.id === link.connectionId) ?? connections[0] ?? null;
  return { connection, model: link.model.trim() || connection?.model.trim() || "" };
}

/**
 * The brain a step uses, shown by its control. It is the saved brain, or,
 * for a step never set, the default the app settles from the step's link:
 * the same rule the service applies, read against the same connections, so
 * the page never shows a brain other than the one a run would use.
 */
function brainFor(highlights: HighlightsSettings, connections: readonly HighlightsConnectionSummary[], step: HighlightsAgentStep): HighlightsBrain {
  const link = step === "selection" ? highlights.selectionModel : highlights.titlingModel;
  return highlightsBrainFor(highlights, step, resolveModelTarget(connections, link).connection !== null);
}

/** When a run started waiting on the agent for a step, or null when it is not waiting. */
function waitingSince(awaiting: readonly HighlightsAwaiting[] | undefined, step: HighlightsAgentStep): number | null {
  return awaiting?.find((row) => row.step === step)?.since ?? null;
}

/** The proposal's reason for a pick, matched by its saved times. */
function reasonForPick(proposal: HighlightsProposal | null, pick: HighlightPick): string {
  const picked = proposal?.selection?.picks.find((item) => item.startSec === pick.startSec && item.endSec === pick.endSec);
  return picked?.reason ?? "";
}

/** One feature's connection and model choice in the Brains and model help group. */
function ModelLinkField({
  feature,
  prefix,
  which,
  link,
  connections,
  onSave,
  onError,
}: {
  feature: string;
  prefix: string;
  which: "selectionModel" | "titlingModel";
  link: HighlightsModelLink;
  connections: readonly HighlightsConnectionSummary[];
  onSave: (patch: HighlightsPatch) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [connectionId, setConnectionId] = useState(link.connectionId);
  const [model, setModel] = useState(link.model);
  // The provider's model IDs for one connection (#456). They belong to that
  // connection: a list read for another one is not offered.
  const [modelList, setModelList] = useState<{ connectionId: string; ids: string[] }>({ connectionId: "", ids: [] });
  const chosen = connections.find((item) => item.id === connectionId) ?? connections[0] ?? null;
  const selectedId = chosen?.id ?? "";
  const suggestions = modelList.connectionId === selectedId ? modelList.ids : [];

  // While the list loads, or when the provider did not answer, there is simply
  // nothing to suggest and the field is the text box it always was.
  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let cancelled = false;
    void bridge.highlightsModels?.(selectedId).then((ids) => {
      if (!cancelled) setModelList({ connectionId: selectedId, ids: Array.isArray(ids) ? ids : [] });
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  function save(nextConnectionId: string, nextModel: string): void {
    const nextLink: HighlightsModelLink = { connectionId: nextConnectionId, model: nextModel.trim() };
    const patch: HighlightsPatch = which === "selectionModel" ? { selectionModel: nextLink } : { titlingModel: nextLink };
    void onSave(patch).catch((err: unknown) => {
      onError(plainIpcError(err, "The model help setting could not be saved."));
    });
  }

  return (
    <div className="tts-card-settings" data-testid={`${prefix}-model-help`}>
      <strong>{feature}</strong>
      <label className="stacked-field">
        Connection
        <select
          data-testid={`${prefix}-connection`}
          value={selectedId}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setConnectionId(next);
            save(next, model);
          }}
        >
          <option value="">Shared connection — {connections[0]?.label ?? "Ask"}</option>
          {connections.map((connection) => (
            <option key={connection.id} value={connection.id}>
              {connection.label}{connection.hasKey ? "" : " (no key saved)"}
            </option>
          ))}
        </select>
      </label>
      <label className="stacked-field">
        Model
        <input
          data-testid={`${prefix}-model`}
          list={`${prefix}-model-options`}
          value={model}
          placeholder={chosen?.model || "The connection's model"}
          onChange={(event) => setModel(event.currentTarget.value)}
          onBlur={(event) => save(selectedId, event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              save(selectedId, event.currentTarget.value);
            }
          }}
        />
        <datalist id={`${prefix}-model-options`} data-testid={`${prefix}-model-options`}>
          {suggestions.map((id) => (
            <option key={id} value={id} />
          ))}
        </datalist>
      </label>
      {chosen && !chosen.hasKey ? (
        <span className="form-note" data-testid={`${prefix}-no-key`}>
          This connection has no saved key. Add one under Voice → Ask.
        </span>
      ) : null}
    </div>
  );
}

/**
 * One step's three-way brain choice (#539). The shown value is the brain the
 * step uses right now; for a step never set that is the default its model
 * link already implied, so an install from before agent mode opens with the
 * behavior it already had showing as selected. Choosing saves just that
 * step's brain, the way every control here saves one field.
 */
function BrainField({
  step,
  brain,
  onChoose,
}: {
  step: HighlightsAgentStep;
  brain: HighlightsBrain;
  onChoose: (brain: HighlightsBrain) => void;
}) {
  return (
    <label className="stacked-field" data-testid={`highlights-${step}-brain`}>
      {step === "selection" ? "Who chooses the starting picks" : "Who drafts titles and thumbnail lines"}
      <select data-testid={`highlights-${step}-brain-select`} value={brain} onChange={(event) => onChoose(event.currentTarget.value as HighlightsBrain)}>
        <option value="none">{HIGHLIGHTS_BRAIN_LABELS.none} — the ranked shortlist, picked by hand</option>
        <option value="model">{HIGHLIGHTS_BRAIN_LABELS.model} — the connection and model saved below</option>
        <option value="agent">{HIGHLIGHTS_BRAIN_LABELS.agent} — a run waits for your agent to submit</option>
      </select>
    </label>
  );
}

/**
 * The AI preferences document (#633): one free-text field saved on blur. It
 * remounts when the saved text changes (the folder-field idiom), so the
 * textarea and its counter reset together when an agent writes new text while
 * the page is open.
 */
function AiPreferencesField({ value, onSave }: { value: string; onSave: (text: string) => void }) {
  const [length, setLength] = useState(() => value.length);
  return (
    <div className="highlight-advanced-group" data-testid="highlights-ai-preferences-group">
      <h4>AI preferences</h4>
      <label
        className="stacked-field"
        title="Guides how the AI picks moments and drafts titles and thumbnail lines, using your channel's own conventions. It shapes the draft; you still approve the cut."
      >
        AI preferences
        <textarea
          key={value}
          data-testid="highlights-ai-preferences"
          defaultValue={value}
          rows={6}
          maxLength={HIGHLIGHTS_AI_PREFERENCES_MAX}
          placeholder="Paste an existing style guide here, like title formats and thumbnail-text habits."
          onChange={(event) => setLength(event.currentTarget.value.length)}
          onBlur={(event) => onSave(event.currentTarget.value)}
        />
      </label>
      <span className="count" data-testid="highlights-ai-preferences-count">
        {length.toLocaleString("en-US")} / {HIGHLIGHTS_AI_PREFERENCES_MAX.toLocaleString("en-US")}
      </span>
    </div>
  );
}

/**
 * The Brains and model help group inside Advanced options. Each step's brain comes first, since
 * it decides what running that step does. The connection and model each
 * step's model brain calls follow, but only when a connection exists; with
 * none they are one plain note, not dead controls. The brain choices stay,
 * because none and the agent need no connection.
 */
function ModelHelp({
  connections,
  highlights,
  brains,
  onSave,
  onError,
}: {
  connections: readonly HighlightsConnectionSummary[];
  highlights: HighlightsSettings;
  brains: Record<HighlightsAgentStep, HighlightsBrain>;
  onSave: (patch: HighlightsPatch) => Promise<void>;
  onError: (message: string) => void;
}) {
  function chooseBrain(step: HighlightsAgentStep, brain: HighlightsBrain): void {
    const patch: HighlightsPatch = step === "selection" ? { selectionBrain: brain } : { titlingBrain: brain };
    void onSave(patch).catch((err: unknown) => {
      onError(plainIpcError(err, "The brain setting could not be saved."));
    });
  }

  return (
    <div className="highlight-advanced-group" data-testid="highlights-model-help">
      <h4>Brains and model help</h4>
      {connections.length === 0 ? (
        <p className="form-note" data-testid="highlights-model-note">
          No model connection is set up yet. Add one under Voice → Ask: open a character, then add a key under Try it. Everything on this page works without one.
        </p>
      ) : null}
      <BrainField step="selection" brain={brains.selection} onChoose={(brain) => chooseBrain("selection", brain)} />
      <BrainField step="titling" brain={brains.titling} onChoose={(brain) => chooseBrain("titling", brain)} />
      {connections.length === 0 ? null : (
        <>
          <ModelLinkField key={`selection-${highlights.selectionModel.connectionId}-${highlights.selectionModel.model}`} feature="Selection" prefix="highlights-selection" which="selectionModel" link={highlights.selectionModel} connections={connections} onSave={onSave} onError={onError} />
          <ModelLinkField key={`titling-${highlights.titlingModel.connectionId}-${highlights.titlingModel.model}`} feature="Titling" prefix="highlights-titling" which="titlingModel" link={highlights.titlingModel} connections={connections} onSave={onSave} onError={onError} />
        </>
      )}
    </div>
  );
}

/** One source file row. Clicking it chooses the recording the next run analyzes; in multi-select it is a checkbox. */
function SourceRow({ file, selected, multi, onSelect, onToggle }: {
  file: HighlightsSourceFile;
  selected: boolean;
  multi?: boolean;
  onSelect: () => void;
  onToggle?: () => void;
}) {
  const body = (
    <span className="setup-step-copy">
      <strong>{file.name}</strong>
      <span className="count">{formatSize(file.sizeBytes)} · {formatWhen(file.modifiedAt)}</span>
    </span>
  );
  const badges = (
    <>
      {file.hasSignals ? (
        <span className="chip" data-testid={`highlight-signals-${file.name}`}>Session signals</span>
      ) : null}
      {!multi && selected ? <span className="chip">Selected</span> : null}
    </>
  );
  if (multi) {
    return (
      <label className="check-row" data-testid={`highlight-source-${file.name}`}>
        <input type="checkbox" checked={selected} onChange={() => onToggle?.()} />
        {body}
        {badges}
      </label>
    );
  }
  return (
    <button
      type="button"
      data-testid={`highlight-source-${file.name}`}
      aria-pressed={selected}
      onClick={onSelect}
    >
      {body}
      {badges}
    </button>
  );
}

/** One archived past-stream row. A bound row starts (or opens) a clip run; negative rows are not startable. */
function PastStreamRow({ session, busy, multi, selected, onStart, onOpen, onToggle }: {
  session: HighlightsSessionRow;
  busy: boolean;
  multi?: boolean;
  selected?: boolean;
  onStart: () => void;
  onOpen: () => void;
  onToggle?: () => void;
}) {
  const dateLabel = `Stream · ${formatWhen(session.vodCreatedAtMs ?? session.startedAtMs)}`;
  const label = session.state === "bound" && session.title ? session.title : dateLabel;
  const startable = session.state === "bound";
  return (
    <li data-testid={`highlight-session-${session.sessionId}`}>
      {multi ? (
        <label className="check-row">
          <input type="checkbox" checked={selected === true} disabled={!startable} onChange={() => onToggle?.()} />
          <span className="setup-step-copy">
            <strong>{label}</strong>
            <span className="count">Streamed {formatWhen(session.startedAtMs)}</span>
          </span>
        </label>
      ) : (
        <span className="setup-step-copy">
          <strong>{label}</strong>
          <span className="count">Streamed {formatWhen(session.startedAtMs)}</span>
        </span>
      )}
      {session.state === "bound" ? (
        <span className="chip" data-testid={`highlight-session-state-${session.sessionId}`}>
          {session.runId ? "Started" : "Ready to start"}
        </span>
      ) : null}
      {session.state === "vod-missing" ? (
        <span className="form-note" data-testid={`highlight-session-state-${session.sessionId}`}>
          {session.reason ?? "No VOD found — it may have expired, still be processing, or VOD storage is off for the channel"}
        </span>
      ) : null}
      {session.state === "ambiguous" ? (
        <span className="form-note" data-testid={`highlight-session-state-${session.sessionId}`}>
          Several VODs match this stream. Choosing the right one isn&apos;t available yet.
        </span>
      ) : null}
      {session.state === "unbound" ? (
        <span className="form-note" data-testid={`highlight-session-state-${session.sessionId}`}>
          No VOD is matched to this stream yet.
        </span>
      ) : null}
      {!multi && startable && session.runId ? (
        <button type="button" className="ghost" data-testid={`highlight-session-open-${session.sessionId}`} onClick={onOpen}>
          Open run
        </button>
      ) : null}
      {!multi && startable && !session.runId ? (
        <button type="button" className="primary" data-testid={`highlight-session-start-${session.sessionId}`} disabled={busy} onClick={onStart}>
          {busy ? "Starting…" : "Make highlights"}
        </button>
      ) : null}
    </li>
  );
}

/**
 * The start area's destination choice. It renders only when Cantrip can take
 * the run; the parent leaves the shipped start area untouched otherwise.
 */
export function HighlightsDestination({
  destination,
  onChange,
}: {
  destination: "pc" | "cantrip";
  onChange: (next: "pc" | "cantrip") => void;
}) {
  return (
    <fieldset className="dash-choice" data-testid="highlights-destination">
      <legend>Process on:</legend>
      <label>
        <input
          type="radio"
          name="highlights-destination"
          value="pc"
          checked={destination === "pc"}
          onChange={() => onChange("pc")}
        />{" "}
        This PC
      </label>
      <label>
        <input
          type="radio"
          name="highlights-destination"
          value="cantrip"
          checked={destination === "cantrip"}
          onChange={() => onChange("cantrip")}
        />{" "}
        Cantrip
      </label>
    </fieldset>
  );
}

/**
 * The hosted start's confirmation panel (Wave 5.3). It states what Cantrip
 * quoted, per source, before anything uploads: fresh vs kept, the count total,
 * the bundle size, and a clearly labelled rough upload time.
 */
export function HostedQuotePanel({
  quote,
  busy,
  error,
  onStart,
  onCancel,
}: {
  quote: HostedQuoteView;
  busy: boolean;
  error: string;
  onStart: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal labelledBy="hosted-quote-title" testId="hosted-quote">
      <h2 id="hosted-quote-title">Process on Cantrip?</h2>
      <p className="form-note">
        Cantrip will transcribe these segments and find the moments. Only the cut segments upload — never the full recording.
      </p>
      <ul className="hits" data-testid="hosted-quote-sources">
        {quote.sources.map((source) => (
          <li key={source.key}>
            <span>
              <strong>{source.key}</strong>{" "}
              {source.excludedReason
                ? source.excludedReason
                : source.quiet
                  ? "Quiet — no candidate moments, so nothing uploads"
                  : `${source.freshOrKept} · ${formatFootage(source.mediaSeconds)} of media`}
              {source.keptClaimRejected ? " · kept claim rejected, so it counts as fresh" : ""}
            </span>
          </li>
        ))}
      </ul>
      <p className="count" data-testid="hosted-quote-counts">
        {quote.countsNeeded} count{quote.countsNeeded === 1 ? "" : "s"} needed
      </p>
      <p className="count" data-testid="hosted-quote-upload">
        Upload size: {formatSize(quote.totalUploadBytes)}
      </p>
      <p className="form-note" data-testid="hosted-quote-time">
        Rough upload time: about {quote.roughUploadMinutes < 0.1 ? "under 0.1" : quote.roughUploadMinutes.toFixed(1)} minutes at an assumed 10 Mbps uplink.
      </p>
      {error ? <p className="form-error" data-testid="hosted-quote-error">{error}</p> : null}
      <div className="form-actions">
        <button type="button" className="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="primary" data-testid="hosted-quote-start" onClick={onStart} disabled={busy}>
          {busy ? "Starting…" : "Start"}
        </button>
      </div>
    </Modal>
  );
}

/** The convert-to-local confirm (Wave 5.4). Names the counts already debited. */
function HostedConvertPanel({
  preview,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  preview: HostedConvertPreview;
  busy: boolean;
  error: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal labelledBy="hosted-convert-title" testId="hosted-convert">
      <h2 id="hosted-convert-title">Move this run back to this PC?</h2>
      <p className="form-note">
        Cantrip stops the hosted job. Any counts already debited stay debited; the undispatched reservation releases.
      </p>
      {preview.unsubmitted ? (
        <p className="count" data-testid="hosted-convert-counts">Nothing was submitted to Cantrip, so nothing is debited.</p>
      ) : (
        <p className="count" data-testid="hosted-convert-counts">
          {preview.debitedCounts} count{preview.debitedCounts === 1 ? " is" : "s are"} already debited and stay debited.
        </p>
      )}
      {preview.chargedSources.length > 0 ? (
        <ul className="hits" data-testid="hosted-convert-sources">
          {preview.chargedSources.map((source) => (
            <li key={source.sourceKey}>
              <span><strong>{source.sourceKey}</strong> · charged {Object.entries(source.counts ?? {}).map(([kind, count]) => `${count} ${kind}`).join(", ") || "counts"}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="form-error" data-testid="hosted-convert-error">{error}</p> : null}
      <div className="form-actions">
        <button type="button" className="ghost" onClick={onCancel} disabled={busy}>Keep it on Cantrip</button>
        <button type="button" className="primary" data-testid="hosted-convert-confirm" onClick={onConfirm} disabled={busy}>
          {busy ? "Moving…" : "Move to this PC"}
        </button>
      </div>
    </Modal>
  );
}

/** One run. The main area selects it; Cancel, Retry, and Discard sit beside it, never inside it. */
export function HighlightRunCard({
  run,
  selected,
  now,
  busy,
  onSelect,
  onCancel,
  onRetry,
  onDiscard,
  onConvert,
}: {
  run: HighlightsRunView;
  selected: boolean;
  now: number;
  busy: boolean;
  onSelect: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onDiscard: () => void;
  onConvert: () => void;
}) {
  const running = run.status === "running";
  const stalled = running && now - run.heartbeat > HIGHLIGHT_HEARTBEAT_STALE_MS;
  const ageSec = Math.max(0, Math.round((now - run.heartbeat) / 1000));
  const failedStep = run.report?.status === "failed" ? run.report.failedStep : undefined;
  const retryable = run.status === "failed" || run.status === "interrupted";
  return (
    <li>
      <button type="button" className="highlight-run-main" data-testid={`highlight-run-${run.runId}`} aria-pressed={selected} onClick={onSelect}>
        <span className="chips">
          <strong>{run.sourceName}</strong>
          {run.noTranscript ? (
            <span className="chip" data-testid={`highlight-no-transcript-${run.runId}`}>No transcript — built from activity signals</span>
          ) : null}
          {selected ? <span className="chip">Selected</span> : null}
        </span>
        <span className="count">
          {formatWhen(run.createdAt)} · {HIGHLIGHT_STEP_LABELS[run.step]} · {STATUS_LABELS[run.status]}
        </span>
        {running ? (
          <span
            className={stalled ? "form-error" : "count"}
            data-testid={`highlight-heartbeat-${run.runId}`}
          >
            {stalled ? `Stalled · no heartbeat for ${ageSec}s` : `Heartbeat ${ageSec}s ago`}
          </span>
        ) : null}
        {running && run.stepDetail ? <span className="form-note" data-testid={`highlight-detail-${run.runId}`}>{run.stepDetail}</span> : null}
        {run.hosted ? (
          <span className="form-note" data-testid={`highlight-hosted-${run.runId}`}>
            {HOSTED_STAGE_LABELS[run.hosted.stage]}{run.hosted.detail ? ` · ${run.hosted.detail}` : ""}
          </span>
        ) : null}
        {run.report ? (
          <span className="form-note" data-testid={`highlight-report-${run.runId}`}>{run.report.summary}</span>
        ) : null}
        {run.report?.hosted ? (
          <span className="form-note" data-testid={`highlight-hosted-report-${run.runId}`}>
            {run.report.hosted.sources.map((source, index) => (
              <span key={source.sourceKey}>
                {index > 0 ? <br /> : null}
                {source.name}: {source.outcome}
                {source.countsCharged ? ` · charged ${Object.values(source.countsCharged).reduce((total, count) => total + count, 0)}` : ""}
              </span>
            ))}
            {run.report.hosted.releasedCounts > 0 ? (
              <span>
                <br />
                Released {run.report.hosted.releasedCounts} count{run.report.hosted.releasedCounts === 1 ? "" : "s"}
              </span>
            ) : null}
          </span>
        ) : null}
        {run.cleanup && run.cleanup.length > 0 ? (
          <span className="form-note" data-testid={`highlights-cleanup-${run.runId}`}>
            {run.cleanup.flatMap((event) => [
              ...event.deleted.map((item) => `${baseName(item.path)} · ${formatSize(item.sizeBytes)} · ${cleanupRuleLabel(item.rule)}`),
              ...event.skipped.map((item) => `Kept ${baseName(item.path)} — ${item.reason}`),
            ]).map((line, index) => (
              <span key={`${index}-${line}`}>
                {index > 0 ? <br /> : null}
                {line}
              </span>
            ))}
          </span>
        ) : null}
        {failedStep ? (
          <span className="form-error" data-testid={`highlight-failure-${run.runId}`}>
            {HIGHLIGHT_STEP_LABELS[failedStep]}: {run.report?.reason || "The step failed."}
          </span>
        ) : null}
        {run.awaitingAgent?.map((waiting) => (
          <span className="form-note" key={waiting.step} data-testid={`highlight-awaiting-${waiting.step}-${run.runId}`}>
            {waiting.step === "selection" ? "Waiting for your agent to choose the picks" : "Waiting for your agent to draft titles"}, since {formatWhen(waiting.since)}. Change that step's brain in Brains and model help to stop waiting.
          </span>
        ))}
      </button>
      <div className="tts-item-actions">
        {running ? (
          <button
            type="button"
            className="ghost"
            data-testid={`highlight-cancel-${run.runId}`}
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
        ) : null}
        {retryable ? (
          <button
            type="button"
            className="ghost"
            data-testid={`highlight-retry-${run.runId}`}
            disabled={busy}
            onClick={onRetry}
          >
            Retry
          </button>
        ) : null}
        {run.hosted && run.hosted.stage !== "failed" && run.hosted.stage !== "cancelled" && run.hosted.stage !== "expired" ? (
          <button
            type="button"
            className="ghost"
            data-testid={`highlight-convert-${run.runId}`}
            disabled={busy}
            onClick={onConvert}
          >
            Convert to local
          </button>
        ) : null}
        <button
          type="button"
          className="ghost"
          data-testid={`highlight-discard-${run.runId}`}
          disabled={busy}
          onClick={onDiscard}
        >
          Discard
        </button>
      </div>
    </li>
  );
}

/** One candidate card. A failed frame simply has no image. */
export function HighlightCandidateCard({
  candidate,
  picked,
  onPick,
  onReject,
  durationSec,
  onSplit,
}: {
  candidate: HighlightsCandidateView;
  picked: boolean;
  onPick: () => void;
  onReject: () => void;
  /** The recording's length, so an event's span bar can show where it sits. Zero or absent uses the card's own scale. */
  durationSec?: number;
  /** Split an event candidate into its parts in the review's working list. */
  onSplit?: () => void;
}) {
  const badges = candidateBadges(candidate.reasons);
  const image = candidate.thumbnail ? bytesToDataUrl(candidate.thumbnail) : "";
  const key = Math.round(candidate.startSec);
  const parts = candidate.parts ?? [];
  const hasParts = parts.length > 0;
  const scaleStart = durationSec !== undefined && durationSec > 0 ? 0 : candidate.startSec;
  const scaleEnd = durationSec !== undefined && durationSec > 0 ? durationSec : Math.max(candidate.endSec, candidate.startSec + 1);
  const percent = (atSec: number): number => {
    const width = Math.max(1e-9, scaleEnd - scaleStart);
    return Math.max(0, Math.min(100, ((atSec - scaleStart) / width) * 100));
  };
  const boundaries = parts.flatMap((part) => [part.startSec, part.endSec]);
  return (
    <li data-testid="highlight-candidate">
      <div className="file-row">
        {image ? <img className="highlight-thumb" src={image} alt="" /> : <span className="highlight-thumb none" aria-hidden="true" />}
        <div className="tts-card-settings">
          <header className="dash-panel-head">
            <strong>{formatCandidateRange(candidate.startSec, candidate.endSec)}</strong>
            <span className="count">Score {candidate.score.toFixed(2)}</span>
          </header>
          {hasParts ? (
            <div className="candidate-span" data-testid="candidate-span">
              <div className="candidate-span-bar" data-testid="candidate-span-bar">
                <span
                  className="candidate-span-range"
                  style={{ left: `${percent(candidate.startSec)}%`, width: `${percent(candidate.endSec) - percent(candidate.startSec)}%` }}
                />
                {parts.map((part, index) => (
                  <span
                    key={`part-${index}`}
                    className="candidate-span-part"
                    data-testid={`candidate-span-part-${index}`}
                    style={{ left: `${percent(part.startSec)}%`, width: `${percent(part.endSec) - percent(part.startSec)}%` }}
                  />
                ))}
                {boundaries.map((atSec, index) => (
                  <span
                    key={`tick-${index}`}
                    className="candidate-span-tick"
                    data-testid={`candidate-span-tick-${index}`}
                    style={{ left: `${percent(atSec)}%` }}
                  />
                ))}
              </div>
              <p className="form-note" data-testid="candidate-span-note">
                Event span with {parts.length} moment{parts.length === 1 ? "" : "s"} inside. Split it to pick the moments separately.
              </p>
            </div>
          ) : null}
          {badges.length > 0 ? (
            <div className="chips">
              {badges.map((badge) => (
                <span key={badge.id} className="chip" data-testid={`candidate-badge-${badge.id}`}>
                  {badge.label}
                </span>
              ))}
            </div>
          ) : null}
          <p className="form-note">{candidate.transcript || "No transcript here."}</p>
          <div className="tts-item-actions">
            <button
              type="button"
              className={picked ? "primary" : "ghost"}
              data-testid={`candidate-pick-${key}`}
              onClick={onPick}
            >
              {picked ? "Unpick" : "Pick"}
            </button>
            {hasParts && onSplit ? (
              <button type="button" className="ghost" data-testid="candidate-split" onClick={onSplit}>
                Split
              </button>
            ) : null}
            <button type="button" className="ghost" data-testid={`candidate-reject-${key}`} onClick={onReject}>
              Reject
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

/** One source's candidate group (#753 MS-6, design §6.1). The picked cards and the top of the shortlist show first; the rest expand inline. */
function CandidateGroupSection({
  group,
  picks,
  rejected,
  multiSource,
  expanded,
  onToggleExpand,
  onPick,
  onReject,
  onSplit,
}: {
  group: HighlightsCandidateGroup;
  picks: readonly HighlightPick[];
  rejected: readonly string[];
  multiSource: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onPick: (candidate: HighlightsCandidateView) => void;
  onReject: (candidate: HighlightsCandidateView) => void;
  onSplit: (candidate: HighlightsCandidateView) => void;
}) {
  const visible = group.candidates
    .filter((candidate) => !rejected.includes(candidateRejectionKey(candidate, multiSource)))
    .map((candidate) => ({ candidate, picked: pickIndexForCandidate(candidate, picks) >= 0 }));
  const shown = expanded ? visible : visible.filter((item, index) => item.picked || index < 3);
  const hidden = visible.length - shown.length;
  return (
    <section className="dash-panel" data-testid={`highlight-candidates-group-${group.key}`}>
      <header className="dash-panel-head">
        <h4>{group.name}</h4>
        <span className="chip">{sourceKindLabel(group.kind)}</span>
        {group.durationSec > 0 ? <span className="count">{formatClock(group.durationSec)}</span> : null}
        {group.degraded ? (
          <span className="chip" data-testid={`highlight-candidates-group-degraded-${group.key}`}>Signals only</span>
        ) : null}
        <span className="count" data-testid={`highlight-candidates-group-subtotal-${group.key}`}>
          {group.candidates.length} candidates · {group.pickedCount} picked · {formatDuration(group.pickedDurationSec)}
        </span>
      </header>
      <ul className="tts-list">
        {shown.map(({ candidate, picked }) => (
          <HighlightCandidateCard
            key={`${group.key}-${candidate.startSec}-${candidate.endSec}`}
            candidate={candidate}
            picked={picked}
            durationSec={group.durationSec}
            onPick={() => onPick(candidate)}
            onReject={() => onReject(candidate)}
            onSplit={() => onSplit(candidate)}
          />
        ))}
      </ul>
      {hidden > 0 ? (
        <button type="button" className="ghost" data-testid={`highlight-candidates-more-${group.key}`} onClick={onToggleExpand}>
          {hidden} more candidate{hidden === 1 ? "" : "s"} in this stream
        </button>
      ) : null}
      {expanded && visible.length > 3 ? (
        <button type="button" className="ghost" data-testid={`highlight-candidates-fewer-${group.key}`} onClick={onToggleExpand}>
          Show fewer
        </button>
      ) : null}
    </section>
  );
}

/** One pool entry row in the browser: source label, range, duration, availability, and a checkbox. */
function PoolEntryRow({
  state,
  checked,
  onToggle,
  onDelete,
  onSelfContained,
  onKeep,
  busy,
  confirmDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  state: PoolEntryState;
  checked: boolean;
  onToggle: () => void;
  onDelete: () => void;
  onSelfContained: () => void;
  onKeep: () => void;
  busy: boolean;
  confirmDelete: boolean;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  const { entry, availability, reason } = state;
  const cantrip: PoolEntryCantripState | undefined = state.cantrip;
  const duration = entry.origin.endSec - entry.origin.startSec;
  const onCantrip = cantrip?.shelf === "cantrip" || cantrip?.shelf === "both";
  return (
    <li data-testid={`highlights-pool-entry-${entry.poolId}`}>
      <label className="check-row">
        <input type="checkbox" checked={checked} onChange={onToggle} />
        <span className="setup-step-copy">
          <strong>{entry.origin.runLabel}</strong>
          <span className="count">{formatCandidateRange(entry.origin.startSec, entry.origin.endSec)}</span>
        </span>
      </label>
      <span className="chips">
        <span className="chip" data-testid={`highlights-pool-availability-${entry.poolId}`}>{availability}</span>
        {cantrip ? (
          <span className="chip" data-testid={`highlights-pool-shelf-${entry.poolId}`}>{POOL_SHELF_LABELS[cantrip.shelf]}</span>
        ) : null}
        {entry.origin.source.kind === "file" ? <span className="chip">{formatDuration(duration)}</span> : null}
      </span>
      {reason ? <span className="form-note">{reason}</span> : null}
      {cantrip?.error ? (
        <span className="form-note" data-testid={`highlights-pool-keep-error-${entry.poolId}`}>Couldn&apos;t keep it on Cantrip: {cantrip.error}</span>
      ) : null}
      {confirmDelete ? (
        <div className="form-note" data-testid={`highlights-pool-delete-confirm-${entry.poolId}`}>
          This also removes it from Cantrip.
          <div className="tts-item-actions">
            <button type="button" className="ghost" data-testid={`highlights-pool-delete-confirm-yes-${entry.poolId}`} onClick={onConfirmDelete}>
              Remove from both
            </button>
            <button type="button" className="ghost" data-testid={`highlights-pool-delete-confirm-no-${entry.poolId}`} onClick={onCancelDelete}>
              Keep it
            </button>
          </div>
        </div>
      ) : null}
      <div className="tts-item-actions">
        {entry.origin.source.kind === "file" && availability !== "ready-copied" ? (
          <button type="button" className="ghost" data-testid={`highlights-pool-self-contained-${entry.poolId}`} disabled={busy} onClick={onSelfContained}>
            Make self-contained
          </button>
        ) : null}
        {cantrip && !onCantrip ? (
          <button type="button" className="ghost" data-testid={`highlights-pool-keep-${entry.poolId}`} disabled={busy || cantrip.keeping} onClick={onKeep}>
            {busy || cantrip.keeping ? "Keeping…" : "Keep on Cantrip"}
          </button>
        ) : null}
        {cantrip && onCantrip ? (
          <span className="chip" data-testid={`highlights-pool-kept-${entry.poolId}`}>On Cantrip</span>
        ) : null}
        <button type="button" className="ghost" data-testid={`highlights-pool-delete-${entry.poolId}`} disabled={busy} onClick={onDelete}>
          Remove
        </button>
      </div>
    </li>
  );
}

/**
 * The compilation pool browser (Doors A/B, design §4.4/§6.4), beside the
 * source picker. Entries are grouped by collection with Unsorted last; checked
 * entries assemble a new run.
 */
function PoolBrowser({
  material,
  error,
  checked,
  busy,
  onRefresh,
  onToggle,
  onStart,
  onStartHosted,
  hostedAvailable,
  hostedBusy,
  onDelete,
  onSelfContained,
  onKeep,
  deleteConfirmId,
  onCancelDelete,
  onCreateCollection,
  onRenameCollection,
  onDeleteCollection,
  onTagEntry,
}: {
  material: PoolMaterial | null;
  error: string;
  checked: readonly string[];
  busy: string;
  onRefresh: () => void;
  onToggle: (poolId: string) => void;
  onStart: () => void;
  onStartHosted: () => void;
  hostedAvailable: boolean;
  hostedBusy: boolean;
  onDelete: (poolId: string) => void;
  onSelfContained: (poolId: string) => void;
  onKeep: (poolId: string) => void;
  deleteConfirmId: string;
  onCancelDelete: () => void;
  onCreateCollection: (name: string) => void;
  onRenameCollection: (collectionId: string, name: string) => void;
  onDeleteCollection: (collectionId: string) => void;
  onTagEntry: (poolId: string, collectionIds: string[]) => void;
}) {
  const [newCollection, setNewCollection] = useState("");
  const collections = material?.collections ?? [];
  const entries = material?.entries ?? [];
  const cantrip = material?.cantrip;
  const quotaLine = poolQuotaLine(cantrip?.quota ?? null, cantrip?.linked === true);
  const checkedEntries = entries.filter((state) => checked.includes(state.entry.poolId));
  const unavailable = checkedEntries.find((state) => state.availability === "unavailable");
  const groups: { id: string; name: string; entries: PoolEntryState[] }[] = [
    ...collections.map((collection) => ({
      id: collection.collectionId,
      name: collection.name,
      entries: entries.filter((state) => state.entry.collectionIds.includes(collection.collectionId)),
    })),
    { id: "", name: "Unsorted", entries: entries.filter((state) => state.entry.collectionIds.length === 0) },
  ];
  return (
    <section className="dash-panel" data-testid="highlights-pool">
      <header className="dash-panel-head">
        <h3>Saved moments</h3>
        <button type="button" className="ghost" data-testid="highlights-pool-refresh" onClick={onRefresh}>Refresh</button>
      </header>
      {quotaLine ? (
        <p className="form-note" data-testid="highlights-pool-quota">{quotaLine}</p>
      ) : null}
      {cantrip?.pending ? (
        <p className="form-note" data-testid="highlights-pool-sync-pending">
          {cantrip.notice ?? "Cantrip could not be reached, so the pool sync is waiting to retry."}
        </p>
      ) : null}
      {error ? <p className="form-note" data-testid="highlights-pool-error">{error}</p> : null}
      <div className="tts-item-actions">
        <input
          data-testid="highlights-pool-new-collection"
          placeholder="New collection"
          value={newCollection}
          onChange={(event) => setNewCollection(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onCreateCollection(newCollection);
              setNewCollection("");
            }
          }}
        />
        <button
          type="button"
          className="ghost"
          data-testid="highlights-pool-create-collection"
          disabled={!newCollection.trim()}
          onClick={() => {
            onCreateCollection(newCollection);
            setNewCollection("");
          }}
        >
          Create collection
        </button>
      </div>
      {entries.length === 0 ? (
        <p className="form-note" data-testid="highlights-pool-empty">
          Save a run&apos;s picks to build a compilation later.
        </p>
      ) : (
        groups.filter((group) => group.entries.length > 0).map((group) => (
          <div key={group.id || "unsorted"} data-testid={`highlights-pool-group-${group.id || "unsorted"}`}>
            <header className="dash-panel-head">
              <h4>{group.name}</h4>
              {group.id ? (
                <div className="tts-item-actions">
                  <input
                    data-testid={`highlights-pool-rename-${group.id}`}
                    defaultValue={group.name}
                    onBlur={(event) => {
                      const name = event.currentTarget.value.trim();
                      if (name && name !== group.name) onRenameCollection(group.id, name);
                    }}
                  />
                  <button type="button" className="ghost" data-testid={`highlights-pool-delete-collection-${group.id}`} onClick={() => onDeleteCollection(group.id)}>
                    Delete collection
                  </button>
                </div>
              ) : null}
            </header>
            <ul className="tts-list">
              {group.entries.map((state) => (
                <div key={state.entry.poolId}>
                  <PoolEntryRow
                    state={state}
                    checked={checked.includes(state.entry.poolId)}
                    onToggle={() => onToggle(state.entry.poolId)}
                    onDelete={() => onDelete(state.entry.poolId)}
                    onSelfContained={() => onSelfContained(state.entry.poolId)}
                    onKeep={() => onKeep(state.entry.poolId)}
                    busy={busy === state.entry.poolId}
                    confirmDelete={deleteConfirmId === state.entry.poolId}
                    onConfirmDelete={() => onDelete(state.entry.poolId)}
                    onCancelDelete={onCancelDelete}
                  />
                  {collections.length > 0 ? (
                    <span className="chips" data-testid={`highlights-pool-tags-${state.entry.poolId}`}>
                      {collections.map((collection) => (
                        <label key={collection.collectionId} className="check-row">
                          <input
                            type="checkbox"
                            checked={state.entry.collectionIds.includes(collection.collectionId)}
                            onChange={(event) => {
                              const next = event.currentTarget.checked
                                ? [...state.entry.collectionIds, collection.collectionId]
                                : state.entry.collectionIds.filter((id) => id !== collection.collectionId);
                              onTagEntry(state.entry.poolId, next);
                            }}
                          />
                          {collection.name}
                        </label>
                      ))}
                    </span>
                  ) : null}
                </div>
              ))}
            </ul>
          </div>
        ))
      )}
      <div className="tts-item-actions">
        <button type="button" className="primary" data-testid="highlights-pool-start" disabled={checkedEntries.length === 0 || Boolean(unavailable) || busy !== ""} onClick={onStart}>
          Start compilation
        </button>
        {hostedAvailable ? (
          <button
            type="button"
            className="ghost"
            data-testid="highlights-pool-start-hosted"
            disabled={checkedEntries.length === 0 || Boolean(unavailable) || busy !== "" || hostedBusy}
            onClick={onStartHosted}
          >
            {hostedBusy ? "Preparing…" : "Start on Cantrip"}
          </button>
        ) : null}
        <span className="count" data-testid="highlights-pool-checked-count">
          {checkedEntries.length} selected
        </span>
      </div>
      {unavailable ? (
        <p className="form-note" data-testid="highlights-pool-unavailable">
          {unavailable.reason ?? "That saved moment is unavailable."}
        </p>
      ) : null}
    </section>
  );
}
function ReviewPreview({ runId, name }: { runId: string; name: string }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let cancelled = false;
    bridge.highlightsMediaRead(runId, name).then((media) => {
      if (cancelled || !media) return;
      const src = media.bytes instanceof Uint8Array ? media.bytes : new Uint8Array(media.bytes);
      const copy = new Uint8Array(src.length);
      copy.set(src);
      setUrl(URL.createObjectURL(new Blob([copy.buffer as ArrayBuffer], { type: media.mime })));
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [runId, name]);
  if (!url) return <div className="highlight-preview none" data-testid="highlight-preview" />;
  return <video className="highlight-preview" data-testid="highlight-preview" src={url} controls />;
}

/** One thumbnail option, fetched as bytes and shown as an image. The prefix names its pick (reel or VOD). */
function ThumbnailOption({ runId, option, name, prefix, chosen, busy, onChoose }: {
  runId: string;
  option: "option-a" | "option-b";
  name: string;
  /** The pick's testid base: `highlight-thumbnail` (reel) or `highlight-vod-thumbnail`. */
  prefix: string;
  chosen: boolean;
  busy: boolean;
  onChoose: () => void;
}) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let cancelled = false;
    bridge.highlightsMediaRead(runId, name).then((media) => {
      if (cancelled || !media) return;
      setSrc(bytesToDataUrl(media));
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [runId, name]);
  return (
    <div className="tts-card-settings" data-testid={`${prefix}-${option}`}>
      {src ? <img className="highlight-thumb" src={src} alt="" /> : <span className="highlight-thumb none" aria-hidden="true" />}
      <button type="button" className={chosen ? "primary" : "ghost"} data-testid={`${prefix}-choose-${option}`} disabled={busy} onClick={onChoose}>
        {chosen ? "Chosen" : "Choose"}
      </button>
    </div>
  );
}

/** The reel thumbnail outcome in plain words, with its surfaced reason (#433, #917). */
function reelThumbnailLine(outcome: HighlightsReviewView["reelThumbnail"], note: HighlightsReviewView["reelThumbnailNote"]): string {
  const reason = note?.trim() ? ` — ${note.trim()}` : "";
  if (outcome === "set") return "Reel thumbnail set.";
  if (outcome === "skipped-no-pick") return "Reel thumbnail: none was picked, so none was set.";
  if (outcome === "failed") return `Reel thumbnail could not be set${reason}.`;
  return "";
}

/** The VOD thumbnail outcome in plain words, with the surfaced reason when there is one (#433). */
function vodThumbnailLine(outcome: HighlightsReviewView["vodThumbnail"], note: HighlightsReviewView["vodThumbnailNote"]): string {
  const reason = note?.trim() ? ` — ${note.trim()}` : "";
  if (outcome === "set") return "VOD thumbnail set.";
  if (outcome === "skipped-no-pick") return "VOD thumbnail: none was picked, so the VOD kept YouTube's thumbnail.";
  if (outcome === "skipped-not-identified") return `VOD thumbnail: the stream's VOD could not be identified${reason}`;
  if (outcome === "failed") return `VOD thumbnail could not be set${reason}`;
  return "";
}

/** The VOD title outcome in plain words, with the surfaced reason when there is one (#914 follow-up). */
function vodTitleStatusLine(outcome: HighlightsReviewView["vodTitleOutcome"], note: HighlightsReviewView["vodTitleNote"]): string {
  const reason = note?.trim() ? ` — ${note.trim()}` : "";
  if (outcome === "set") return "VOD title set.";
  if (outcome === "skipped-no-title") return "VOD title: none was chosen, so the VOD kept its title.";
  if (outcome === "skipped-not-identified") return `VOD title: the stream's VOD could not be identified${reason}`;
  if (outcome === "skipped-unchanged") return "VOD title: already matched, so it was left as-is.";
  if (outcome === "failed") return `VOD title could not be updated${reason}`;
  return "";
}

/** One source's VOD outcome line, labelled by its manifest position (#753 MS-7). */
function sourceVodThumbnailLine(index: number, row: NonNullable<HighlightsReviewView["vodThumbnails"]>[number]): string {
  if (row.note?.trim()) return row.note.trim();
  const stream = `Stream ${index + 1}'s VOD`;
  if (row.outcome === "set") return `${stream}: thumbnail set.`;
  if (row.outcome === "skipped-no-pick") return `${stream}: no thumbnail pick — left as-is`;
  if (row.outcome === "skipped-not-identified") return `${stream}: the VOD could not be identified.`;
  return `${stream}: the thumbnail could not be set.`;
}

/** The review/approval surface for a run that has picks. */
function HighlightReviewSection({
  runId,
  runView,
  noTranscript,
  proposal,
  onProposal,
  canDraftTitles,
  canDraftTitlesWithAgent,
  exportFolder,
  onRendered,
  onOpenThumbnailStyle,
  thumbnailStyleActive = { reel: false, vod: false },
}: {
  runId: string;
  /** The run's row, for the pool's collection proposal and source labels. */
  runView: HighlightsRunView | null;
  /** The run degraded to activity signals because transcription was unavailable. */
  noTranscript: boolean;
  proposal: HighlightsProposal | null;
  onProposal: (proposal: HighlightsProposal) => void;
  canDraftTitles: boolean;
  /** Whether the titling step's brain is the agent, so the step can be handed to it from here. */
  canDraftTitlesWithAgent: boolean;
  /** The saved export folder. Empty means export is unavailable, with the reason shown. */
  exportFolder: string;
  onRendered?: () => void;
  /** The publish-flow shortcut to Settings → Highlights (#913 PR 2). No editing happens here. */
  onOpenThumbnailStyle?: () => void;
  /** Which output types have a saved thumbnail style profile (#965). */
  thumbnailStyleActive?: { reel: boolean; vod: boolean };
}) {
  const [review, setReview] = useState<HighlightsReviewView | null>(null);
  const [reviewError, setReviewError] = useState("");
  const [titlingError, setTitlingError] = useState("");
  const [busy, setBusy] = useState("");
  const [reelLine, setReelLine] = useState("");
  const [vodTitle, setVodTitle] = useState("");
  const [vodLine, setVodLine] = useState("");
  const [logoPath, setLogoPath] = useState("");
  const [exported, setExported] = useState<HighlightsExportResult | null>(null);
  const [exportError, setExportError] = useState("");
  const [publishError, setPublishError] = useState("");
  const [publishThumbnailError, setPublishThumbnailError] = useState("");
  // Door A (#753 MS-6): the checkbox is derived from the run's live pool
  // entries; checking saves, "Save again" shows when the picks changed, and
  // unchecking asks first when copied media would be deleted.
  const [poolState, setPoolState] = useState<PoolRunState | null>(null);
  const [poolCollections, setPoolCollections] = useState<PoolCollection[]>([]);
  const [poolChoiceOpen, setPoolChoiceOpen] = useState(false);
  const [poolCollectionDraft, setPoolCollectionDraft] = useState("");
  const [newPoolCollection, setNewPoolCollection] = useState("");
  const [poolError, setPoolError] = useState("");
  const [poolRemoveConfirm, setPoolRemoveConfirm] = useState(false);
  const [targetMinutes, setTargetMinutes] = useState("");

  const apply = useCallback((view: HighlightsReviewView) => {
    setReview(view);
    setReelLine(view.reelTitleLine);
    setVodTitle(view.vodTitle);
    setVodLine(view.vodTitleLine);
    setTargetMinutes(view.targetDurationMinutes !== undefined && view.targetDurationMinutes > 0 ? String(view.targetDurationMinutes) : "");
    setReviewError("");
  }, []);

  const load = useCallback(() => {
    const bridge = api();
    if (!bridge) return;
    void bridge.highlightsReview(runId).then(apply).catch((err: unknown) => {
      setReviewError(plainIpcError(err, "The review could not be loaded."));
    });
  }, [runId, apply]);

  useEffect(() => {
    load();
  }, [load]);

  const loadPool = useCallback(() => {
    const bridge = api();
    if (!bridge || !bridge.highlightsPoolState || !bridge.highlightsPoolMaterial) return;
    void Promise.all([bridge.highlightsPoolState(runId), bridge.highlightsPoolMaterial()]).then(([state, material]) => {
      setPoolState(state);
      setPoolCollections(material.collections);
      setPoolError("");
    }).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "The saved moments could not be read."));
    });
  }, [runId]);

  useEffect(() => {
    loadPool();
  }, [loadPool]);

  function saveToPool(collectionIds: string[]): void {
    const bridge = api();
    if (!bridge || !bridge.highlightsPoolSave) return;
    setPoolError("");
    setBusy("pool");
    void bridge.highlightsPoolSave(runId, collectionIds).then(() => {
      setPoolChoiceOpen(false);
      setPoolCollectionDraft("");
      loadPool();
    }).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "The picks could not be saved for a future compilation."));
    }).finally(() => setBusy(""));
  }

  function confirmPoolSave(): void {
    const name = newPoolCollection.trim();
    if (!name) {
      saveToPool(poolCollectionDraft ? [poolCollectionDraft] : []);
      return;
    }
    const bridge = api();
    if (!bridge?.highlightsPoolCreateCollection || !bridge.highlightsPoolSave) return;
    setBusy("pool");
    void bridge.highlightsPoolCreateCollection(name).then((collection) => {
      return bridge.highlightsPoolSave!(runId, [collection.collectionId]);
    }).then(() => {
      setPoolChoiceOpen(false);
      setNewPoolCollection("");
      setPoolCollectionDraft("");
      loadPool();
    }).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "The picks could not be saved for a future compilation."));
    }).finally(() => setBusy(""));
  }

  function togglePoolSaved(checked: boolean): void {
    const bridge = api();
    if (!bridge) return;
    if (checked) {
      const proposed = poolCollections.find((collection) => (
        runView !== null && (collection.name === runView.sourceName || runView.sourceNames.includes(collection.name))
      ));
      if (proposed) setPoolCollectionDraft(proposed.collectionId);
      if (poolCollections.length > 0) setPoolChoiceOpen(true);
      else saveToPool([]);
      return;
    }
    if (poolState?.hasCopiedMedia) {
      setPoolRemoveConfirm(true);
      return;
    }
    if (!bridge.highlightsPoolRemoveRun) return;
    setBusy("pool");
    void bridge.highlightsPoolRemoveRun(runId).then(loadPool).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "The saved moments could not be removed."));
    }).finally(() => setBusy(""));
  }

  function saveTarget(value: string): void {
    const bridge = api();
    if (!bridge || !bridge.highlightsReviewTarget) return;
    const numeric = value.trim() === "" ? null : Number(value);
    setBusy("target");
    void bridge.highlightsReviewTarget(runId, numeric !== null && Number.isFinite(numeric) ? Math.trunc(numeric) : null).then((view) => {
      apply(view);
      setTargetMinutes(view.targetDurationMinutes !== undefined && view.targetDurationMinutes > 0 ? String(view.targetDurationMinutes) : "");
    }).catch((err: unknown) => {
      setReviewError(plainIpcError(err, "The target duration could not be saved."));
    }).finally(() => setBusy(""));
  }

  useEffect(() => {
    if (review?.state === "rendered") onRendered?.();
  }, [review?.state, onRendered]);

  function run(action: "start" | "approve" | "reject" | "render"): void {
    const bridge = api();
    if (!bridge) return;
    setBusy(action);
    setReviewError("");
    const call = action === "start"
      ? bridge.highlightsReviewStart(runId, { reelTitleLine: reelLine, vodTitle, vodTitleLine: vodLine })
      : action === "approve"
        ? bridge.highlightsReviewApprove(runId)
        : action === "reject"
          ? bridge.highlightsReviewReject(runId)
          : bridge.highlightsReviewRender(runId);
    void call.then(apply).catch((err: unknown) => {
      setReviewError(plainIpcError(err, "That could not be done."));
    }).finally(() => setBusy(""));
  }

  function generateThumbnails(): void {
    const bridge = api();
    if (!bridge) return;
    setBusy("thumbnails");
    setReviewError("");
    void bridge.highlightsThumbnailGenerate(runId, { reelTitleLine: reelLine, vodTitleLine: vodLine, vodTitle, logoPath }).then(apply).catch((err: unknown) => {
      setReviewError(plainIpcError(err, "The thumbnails could not be generated."));
    }).finally(() => setBusy(""));
  }

  function draftTitles(): void {
    const bridge = api();
    if (!bridge) return;
    setBusy("titles");
    setTitlingError("");
    // With the agent as the brain the step parks the run and lands nothing,
    // so there is no draft to show; the review's own view carries the wait.
    void bridge.highlightsDraftTitles(runId).then((result) => {
      if ("parked" in result) return;
      onProposal(result);
    }).catch((err: unknown) => {
      setTitlingError(plainIpcError(err, "The titles could not be drafted."));
    }).finally(() => setBusy(""));
  }

  function chooseThumbnail(option: "option-a" | "option-b"): void {
    const bridge = api();
    if (!bridge) return;
    setBusy(`choose-${option}`);
    void bridge.highlightsThumbnailChoose(runId, option).then(apply).catch((err: unknown) => {
      setReviewError(plainIpcError(err, "That thumbnail could not be chosen."));
    }).finally(() => setBusy(""));
  }

  /** The VOD pick is its own record, so choosing it never changes the reel pick (#433). */
  function chooseVodThumbnail(option: "option-a" | "option-b", sourceKey?: string): void {
    const bridge = api();
    if (!bridge) return;
    setBusy(`choose-vod-${sourceKey ?? "s1"}-${option}`);
    void bridge.highlightsThumbnailChooseVod(runId, option, sourceKey).then(apply).catch((err: unknown) => {
      setReviewError(plainIpcError(err, "That VOD thumbnail could not be chosen."));
    }).finally(() => setBusy(""));
  }

  function pickLogo(): void {
    const bridge = api();
    if (!bridge) return;
    void bridge.pickMediaFile("image").then((file) => {
      if (file) setLogoPath(file);
    }).catch(() => undefined);
  }

  function exportBundle(): void {
    const bridge = api();
    if (!bridge) return;
    setBusy("export");
    setExportError("");
    void bridge.highlightsExport(runId).then((result) => {
      setExported(result);
    }).catch((err: unknown) => {
      setExportError(plainIpcError(err, "The bundle could not be exported."));
    }).finally(() => setBusy(""));
  }

  /**
   * Upload the reel through the streamer's own connection (#433). A typed
   * refusal (not connected / uploads not allowed) arrives as the service's
   * own sentence and lands on the error line unchanged.
   */
  function publishReel(): void {
    const bridge = api();
    if (!bridge) return;
    setBusy("publish");
    setPublishError("");
    setPublishThumbnailError("");
    void bridge.highlightsPublish(runId).then((result) => {
      apply(result.review);
      if (result.thumbnailError) setPublishThumbnailError(result.thumbnailError);
    }).catch((err: unknown) => {
      setPublishError(plainIpcError(err, "The reel could not be published."));
    }).finally(() => setBusy(""));
  }

  function revealBundle(): void {
    const bridge = api();
    if (!bridge || !exported) return;
    setExportError("");
    void bridge.highlightsReveal(runId, exported.bundleName).catch((err: unknown) => {
      setExportError(plainIpcError(err, "The export could not be shown."));
    });
  }

  if (!review) {
    return <p className="count" data-testid="highlight-review-loading">Loading the review…</p>;
  }

  const stateLabel: Record<HighlightsReviewView["state"], string> = {
    draft: "Draft — pick and preview before approving.",
    "in-review": "In review — approve or reject the cut.",
    approved: "Approved — rendering the reel.",
    rendered: "Rendered.",
    published: "Published.",
  };

  const optionA = review.thumbnails["option-a"];
  const optionB = review.thumbnails["option-b"];
  // The single-source VOD pair (#912). Runs generated before it existed carry
  // no `vodThumbnailOptions` field, so only those keep the shared-pair fallback.
  const vodPair = review.vodThumbnailOptions;
  const vodOptionA = vodPair ? vodPair["option-a"] : optionA;
  const vodOptionB = vodPair ? vodPair["option-b"] : optionB;
  const vodOptionName = (option: "option-a" | "option-b"): string => vodPair ? `vod-${option}.jpg` : `${option}.jpg`;
  // The per-source VOD rows (#753 MS-7). The manifest's summaries name the
  // streams; if a caller built a view without them, the option files still
  // identify which sources have a pair.
  const vodRows = review.sourceSummaries && review.sourceSummaries.length > 1
    ? review.sourceSummaries.map((summary, index) => ({ key: summary.key, name: summary.name, index }))
    : Object.keys(review.vodThumbnailFiles ?? {}).map((key, index) => ({ key, name: key, index }));

  function reviewPickRow(pick: NonNullable<HighlightsReviewView["picks"]>[number]) {
    return (
      <li key={pick.index} data-testid={`highlight-clip-pick-${pick.index}`}>
        <span className="chips">
          <strong>{formatClock(pick.startSec)} – {formatClock(pick.endSec)}</strong>
          {pick.sourceKey ? <span className="chip" data-testid={`highlight-clip-pick-source-${pick.index}`}>{pick.sourceKey}</span> : null}
          {pick.muted ? (
            <span className="chip" data-testid={`highlight-clip-pick-muted-${pick.index}`}>Muted on stream</span>
          ) : null}
        </span>
        {pick.preview ? (
          <ReviewPreview key={pick.preview} runId={runId} name={pick.preview} />
        ) : !pick.ready ? (
          <p className="form-note" data-testid={`highlight-clip-pick-not-ready-${pick.index}`}>
            {pick.reason ?? "The clip media is not ready yet."}
          </p>
        ) : null}
        {pick.transcript ? (
          <p className="form-note" data-testid={`highlight-clip-pick-transcript-${pick.index}`}>{pick.transcript}</p>
        ) : null}
      </li>
    );
  }

  return (
    <section className="dash-panel" data-testid="highlight-review">
      <header className="dash-panel-head">
        <h3>Review</h3>
        {noTranscript ? (
          <span className="chip" data-testid="highlight-review-no-transcript">No transcript — built from activity signals</span>
        ) : null}
        <span className="count" data-testid="highlight-review-state">{stateLabel[review.state]}</span>
      </header>

      <div data-testid="highlight-review-duration">
        <span className="count" data-testid="highlight-review-picked-duration">
          Total picked: {formatDuration(review.pickedDurationSec ?? 0)}
        </span>
        <span className="count" data-testid="highlight-review-target-line">
          {targetLine(review.pickedDurationSec ?? 0, review.targetDurationMinutes ?? 0)}
        </span>
        {review.sourceSummaries && review.sourceSummaries.length > 1 ? (
          <span className="chips" data-testid="highlight-review-source-subtotals">
            {review.sourceSummaries.map((summary) => (
              <span key={summary.key} className="chip">
                {summary.name} · {formatDuration(summary.pickedDurationSec)}
              </span>
            ))}
          </span>
        ) : null}
        {review.oneStreamDominant ? (
          <p className="form-note" data-testid="highlight-review-dominance-note">
            Over 80% of this reel comes from one stream. That is fine, but it may read as one stream&apos;s highlights rather than a compilation.
          </p>
        ) : null}
        <label className="stacked-field" title="A soft target for the reel's length. It never stops a pick.">
          Target duration (minutes)
          <input
            type="number"
            min={0}
            max={HIGHLIGHTS_TARGET_DURATION_MAX}
            data-testid="highlight-target-duration"
            value={targetMinutes}
            placeholder="No target"
            onChange={(event) => setTargetMinutes(event.currentTarget.value)}
            onBlur={(event) => saveTarget(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                saveTarget(event.currentTarget.value);
              }
            }}
          />
        </label>
      </div>

      {poolState ? (
        <div data-testid="highlight-pool-save-group">
          <label className="check-row" title="Save this run's current picks as moments you can compile later.">
            <input
              type="checkbox"
              data-testid="highlight-pool-save"
              checked={poolState.saved}
              onChange={(event) => togglePoolSaved(event.currentTarget.checked)}
            />
            Save this run&apos;s picks for a future compilation
          </label>
          {poolState.saved && poolState.picksChanged ? (
            <button type="button" className="ghost" data-testid="highlight-pool-save-again" disabled={busy !== ""} onClick={() => saveToPool([])}>
              Picks changed since they were saved — Save again
            </button>
          ) : null}
          {poolChoiceOpen ? (
            <div className="tts-card-settings" data-testid="highlight-pool-collection-choice">
              <label className="stacked-field">
                Collection
                <select
                  data-testid="highlight-pool-collection-select"
                  value={poolCollectionDraft}
                  onChange={(event) => setPoolCollectionDraft(event.currentTarget.value)}
                >
                  <option value="">Unsorted</option>
                  {poolCollections.map((collection) => (
                    <option key={collection.collectionId} value={collection.collectionId}>{collection.name}</option>
                  ))}
                </select>
              </label>
              <label className="stacked-field">
                Or a new collection
                <input
                  data-testid="highlight-pool-new-collection-name"
                  value={newPoolCollection}
                  placeholder="New collection name"
                  onChange={(event) => setNewPoolCollection(event.currentTarget.value)}
                />
              </label>
              <div className="tts-item-actions">
                <button type="button" className="primary" data-testid="highlight-pool-collection-confirm" disabled={busy !== ""} onClick={confirmPoolSave}>
                  Save picks
                </button>
                <button type="button" className="ghost" data-testid="highlight-pool-collection-cancel" onClick={() => setPoolChoiceOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
          {poolError ? <p className="form-error" data-testid="highlight-pool-error">{poolError}</p> : null}
        </div>
      ) : null}

      {reviewError ? <p className="form-error" data-testid="highlight-review-error">{reviewError}</p> : null}

      {review.picks && review.picks.length > 0 && review.state !== "draft" ? (
        review.sourceSummaries && review.sourceSummaries.length > 1 ? (
          <div data-testid="highlight-clip-picks">
            {review.sourceSummaries.map((summary) => {
              const rows = review.picks!.filter((pick) => normalizeSourceKey(pick.sourceKey) === summary.key);
              return (
                <details key={summary.key} open className="more-disclosure" data-testid={`highlight-clip-picks-group-${summary.key}`}>
                  <summary>{summary.name} · {rows.length} pick{rows.length === 1 ? "" : "s"} · {formatDuration(summary.pickedDurationSec)}</summary>
                  <ul className="hits">{rows.map((pick) => reviewPickRow(pick))}</ul>
                </details>
              );
            })}
          </div>
        ) : (
          <ul className="hits" data-testid="highlight-clip-picks">
            {review.picks.map((pick) => reviewPickRow(pick))}
          </ul>
        )
      ) : review.previews.length > 0 ? (
        <div className="highlight-previews" data-testid="highlight-previews">
          {review.previews.map((name) => <ReviewPreview key={name} runId={runId} name={name} />)}
        </div>
      ) : null}

      {review.reviewError ? <p className="form-error">{review.reviewError}</p> : null}
      {review.renderError ? <p className="form-error">{review.renderError}</p> : null}

      {review.state === "in-review" ? (
        <div className="tts-item-actions">
          <button type="button" className="primary" data-testid="highlight-review-approve" disabled={busy !== ""} onClick={() => run("approve")}>
            {busy === "approve" ? "Rendering…" : "Approve"}
          </button>
          <button type="button" className="ghost" data-testid="highlight-review-reject" disabled={busy !== ""} onClick={() => run("reject")}>
            Reject
          </button>
        </div>
      ) : null}

      {review.state === "approved" && review.renderError ? (
        <button type="button" className="primary" data-testid="highlight-review-render" disabled={busy !== ""} onClick={() => run("render")}>
          {busy === "render" ? "Rendering…" : "Render again"}
        </button>
      ) : null}

      {(review.state === "rendered" || review.state === "published") && review.createdClips && review.createdClips.length > 0 ? (
        <div data-testid="highlight-created-clips">
          <strong>Clips on your channel</strong>
          <ul className="hits">
            {review.createdClips.map((clip) => (
              <li key={clip.url} data-testid={`highlight-created-clip-${clip.sourceKey ?? "s1"}-${clip.startSec}`}>
                <a
                  href={clip.url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(event) => {
                    const bridge = api();
                    if (!bridge) return;
                    event.preventDefault();
                    void bridge.openExternal(clip.url);
                  }}
                >
                  {clip.title}
                </a>
                <span className="count"> {formatClock(clip.startSec)}–{formatClock(clip.endSec)}</span>
              </li>
            ))}
          </ul>
          <p className="form-note">These clips are public on your Twitch channel and stay there.</p>
        </div>
      ) : null}

      {(review.state === "rendered" || review.state === "published") && review.outputs ? (
        <div data-testid="highlight-review-outputs">
          <strong>Final outputs</strong>
          {review.outputs.reel ? (
            <p data-testid="highlight-review-output-reel">Reel: {review.outputs.reel}</p>
          ) : null}
          <div className="tts-item-actions">
            <button
              type="button"
              className="primary"
              data-testid="highlights-export"
              disabled={busy !== "" || !exportFolder.trim()}
              onClick={exportBundle}
            >
              {busy === "export" ? "Exporting…" : exported ? "Export again" : "Export bundle"}
            </button>
            {review.state === "rendered" ? (
              <button
                type="button"
                className="primary"
                data-testid="highlights-publish"
                disabled={busy !== ""}
                onClick={publishReel}
              >
                {busy === "publish" ? "Publishing…" : "Publish to YouTube"}
              </button>
            ) : null}
            {exported ? (
              <button type="button" className="ghost" data-testid="highlights-reveal" onClick={revealBundle}>
                Show in folder
              </button>
            ) : null}
          </div>
          {review.state === "rendered" ? (
            <p className="form-note" data-testid="highlights-publish-note">
              Uploads the reel to your YouTube channel and sets the thumbnails you picked.
            </p>
          ) : null}
          {!exportFolder.trim() ? (
            <p className="form-note" data-testid="highlights-export-needs-folder">
              Choose an export folder above to export this reel.
            </p>
          ) : null}
          {exported ? (
            <p className="form-note" data-testid="highlights-export-result">Exported to {exported.folder}</p>
          ) : null}
          {exportError ? <p className="form-error" data-testid="highlights-export-error">{exportError}</p> : null}
          {publishError ? <p className="form-error" data-testid="highlights-publish-error">{publishError}</p> : null}
          {publishThumbnailError ? <p className="form-error" data-testid="highlights-publish-thumbnail-error">{publishThumbnailError}</p> : null}
          {review.state === "published" ? (
            <div data-testid="highlights-published">
              <p data-testid="highlights-published-id">Video ID: {review.publishedVideoId || "unknown"}</p>
              <div data-testid="highlights-published-thumbnails">
                {reelThumbnailLine(review.reelThumbnail, review.reelThumbnailNote) ? (
                  <p data-testid="highlights-published-reel-thumbnail">{reelThumbnailLine(review.reelThumbnail, review.reelThumbnailNote)}</p>
                ) : null}
                {review.vodThumbnails?.length ? (
                  review.vodThumbnails.map((row) => {
                    const index = review.sourceSummaries?.findIndex((summary) => summary.key === row.sourceKey) ?? -1;
                    return (
                      <p key={row.sourceKey} data-testid={`highlights-published-vod-thumbnail-${row.sourceKey}`}>
                        {sourceVodThumbnailLine(index >= 0 ? index : 0, row)}
                      </p>
                    );
                  })
                ) : vodThumbnailLine(review.vodThumbnail, review.vodThumbnailNote) ? (
                  <p data-testid="highlights-published-vod-thumbnail">{vodThumbnailLine(review.vodThumbnail, review.vodThumbnailNote)}</p>
                ) : null}
              </div>
              {vodTitleStatusLine(review.vodTitleOutcome, review.vodTitleNote) ? (
                <p data-testid="highlights-published-vod-title">{vodTitleStatusLine(review.vodTitleOutcome, review.vodTitleNote)}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="tts-card-settings" data-testid="highlight-thumbnails">
        <strong>Thumbnails</strong>
        <span className="count" data-testid="highlight-thumbnails-optional">Optional</span>
        {onOpenThumbnailStyle ? (
          <div className="file-row" data-testid="highlight-thumbnail-style">
            <button
              type="button"
              className="text-button"
              data-testid="highlight-thumbnail-style-open"
              onClick={onOpenThumbnailStyle}
            >
              Customize thumbnail style in Settings
            </button>
            <span className="count" data-testid="highlight-thumbnail-style-note">
              {thumbnailStyleActive.reel && thumbnailStyleActive.vod
                ? "Saved Reel and VOD styles apply to thumbnails you generate."
                : thumbnailStyleActive.reel
                  ? "A saved Reel style applies to thumbnails you generate."
                  : thumbnailStyleActive.vod
                    ? "A saved VOD style applies to thumbnails you generate."
                    : "Choose a style in Settings → Highlights to use it on thumbnails you generate."}
            </span>
          </div>
        ) : null}
        <div className="tts-item-actions" data-testid="highlights-draft-titles-actions">
          {canDraftTitles ? (
            <button type="button" className="primary" data-testid="highlights-draft-titles" disabled={busy !== ""} onClick={draftTitles}>
              {busy === "titles" ? "Drafting titles…" : "Draft titles with model"}
            </button>
          ) : null}
          {canDraftTitlesWithAgent ? (
            <button type="button" className="primary" data-testid="highlights-draft-titles-with-agent" disabled={busy !== ""} onClick={draftTitles}>
              {busy === "titles" ? "Handing over…" : "Draft titles with agent"}
            </button>
          ) : null}
        </div>
        {canDraftTitlesWithAgent && review.awaitingAgent?.some((waiting) => waiting.step === "titling") ? (
          <p className="form-note" data-testid="highlights-awaiting-titling">
            Waiting for your agent to draft titles since {formatWhen(waitingSince(review.awaitingAgent, "titling") ?? 0)}. Change Titling's brain in Brains and model help to stop waiting.
          </p>
        ) : null}
        {titlingError ? <p className="form-error" data-testid="highlights-titling-error">{titlingError}</p> : null}
        {proposal?.titling ? (
          <p className="form-note" data-testid="highlights-title-options-note">
            {proposal.titling.agent
              ? `Submitted by your agent ("${proposal.titling.connectionLabel}"). Choose a line in the Reel or VOD section to fill its field.`
              : `Drafted with ${proposal.titling.connectionLabel} · ${proposal.titling.model}. Choose a line in the Reel or VOD section to fill its field.`}
          </p>
        ) : null}
        <section className="highlight-publish-section" data-testid="highlight-thumbnails-reel" aria-label="Reel">
          <h4>Reel</h4>
          <label className="stacked-field">
            Reel thumbnail line
            <input data-testid="highlight-thumbnail-title-reel" value={reelLine} onChange={(event) => setReelLine(event.currentTarget.value)} />
          </label>
          {proposal?.titling ? (
            <div className="chips" data-testid="highlights-reel-line-options">
              {proposal.titling.reelThumbnailLines.map((line, index) => (
                <button
                  key={`reel-${index}`}
                  type="button"
                  className="chip"
                  data-testid={`highlights-reel-line-option-${index}`}
                  aria-pressed={reelLine === line}
                  onClick={() => setReelLine(line)}
                >
                  {line}
                </button>
              ))}
            </div>
          ) : null}
          {optionA || optionB ? (
            <div data-testid="highlight-thumbnail-reel-row">
              <span className="dash-slot-label">Reel thumbnail</span>
              <div className="file-row" data-testid="highlight-thumbnail-options">
                {optionA ? (
                  <ThumbnailOption runId={runId} option="option-a" name="option-a.jpg" prefix="highlight-thumbnail" chosen={review.chosenThumbnail === "option-a"} busy={busy !== ""} onChoose={() => chooseThumbnail("option-a")} />
                ) : null}
                {optionB ? (
                  <ThumbnailOption runId={runId} option="option-b" name="option-b.jpg" prefix="highlight-thumbnail" chosen={review.chosenThumbnail === "option-b"} busy={busy !== ""} onChoose={() => chooseThumbnail("option-b")} />
                ) : null}
              </div>
            </div>
          ) : null}
          {review.thumbnailOptionsNote ? (
            <p className="form-note" data-testid="highlight-thumbnail-options-note">{review.thumbnailOptionsNote}</p>
          ) : null}
        </section>
        <details className="highlight-publish-section" data-testid="highlight-thumbnails-vod">
          <summary>VOD (optional)</summary>
          <p className="form-note" data-testid="highlight-thumbnails-vod-note">
            Nothing here is required. If you don&apos;t pick a VOD thumbnail, the VOD keeps YouTube&apos;s thumbnail.
          </p>
          <label className="stacked-field">
            VOD title (published as the video title)
            <input data-testid="highlight-thumbnail-title-vod" value={vodTitle} onChange={(event) => setVodTitle(event.currentTarget.value)} />
          </label>
          {proposal?.titling ? (
            <div className="chips" data-testid="highlights-title-options">
              {proposal.titling.titles.map((title, index) => (
                <button
                  key={`title-${index}`}
                  type="button"
                  className="chip"
                  data-testid={`highlights-title-option-${index}`}
                  aria-pressed={vodTitle === title}
                  onClick={() => setVodTitle(title)}
                >
                  {title}
                </button>
              ))}
            </div>
          ) : null}
          <label className="stacked-field">
            VOD thumbnail line
            <input data-testid="highlight-thumbnail-line-vod" value={vodLine} onChange={(event) => setVodLine(event.currentTarget.value)} />
          </label>
          {proposal?.titling ? (
            <div className="chips" data-testid="highlights-vod-line-options">
              {proposal.titling.vodThumbnailLines.map((line, index) => (
                <button
                  key={`vod-${index}`}
                  type="button"
                  className="chip"
                  data-testid={`highlights-vod-line-option-${index}`}
                  aria-pressed={vodLine === line}
                  onClick={() => setVodLine(line)}
                >
                  {line}
                </button>
              ))}
            </div>
          ) : null}
          {vodRows.length > 0 ? (
            vodRows.map((summary) => {
              const files = review.vodThumbnailFiles?.[summary.key];
              if (!files || (!files["option-a"] && !files["option-b"])) return null;
              const chosen = review.chosenVodThumbnails?.[summary.key];
              return (
                <div key={summary.key} data-testid={`highlight-vod-thumbnail-row-${summary.key}`}>
                  <span className="dash-slot-label">Stream {summary.index + 1} — {summary.name} VOD thumbnail</span>
                  <p className="form-note" data-testid={`highlight-vod-thumbnail-note-${summary.key}`}>
                    The thumbnail for this stream&apos;s full VOD. If you don&apos;t pick one, that VOD keeps the thumbnail YouTube gives it.
                  </p>
                  <div className="file-row" data-testid={`highlight-vod-thumbnail-options-${summary.key}`}>
                    {files["option-a"] ? (
                      <ThumbnailOption runId={runId} option="option-a" name={files["option-a"]} prefix={`highlight-vod-thumbnail-${summary.key}`} chosen={chosen === "option-a"} busy={busy !== ""} onChoose={() => chooseVodThumbnail("option-a", summary.key)} />
                    ) : null}
                    {files["option-b"] ? (
                      <ThumbnailOption runId={runId} option="option-b" name={files["option-b"]} prefix={`highlight-vod-thumbnail-${summary.key}`} chosen={chosen === "option-b"} busy={busy !== ""} onChoose={() => chooseVodThumbnail("option-b", summary.key)} />
                    ) : null}
                  </div>
                </div>
              );
            })
          ) : vodOptionA || vodOptionB ? (
            <div data-testid="highlight-vod-thumbnail-row">
              <span className="dash-slot-label">VOD thumbnail</span>
              <p className="form-note" data-testid="highlight-vod-thumbnail-note">
                The thumbnail for the full stream VOD. If you don&apos;t pick one, the VOD keeps the thumbnail YouTube gives it.
              </p>
              <div className="file-row" data-testid="highlight-vod-thumbnail-options">
                {vodOptionA ? (
                  <ThumbnailOption runId={runId} option="option-a" name={vodOptionName("option-a")} prefix="highlight-vod-thumbnail" chosen={review.chosenVodThumbnail === "option-a"} busy={busy !== ""} onChoose={() => chooseVodThumbnail("option-a")} />
                ) : null}
                {vodOptionB ? (
                  <ThumbnailOption runId={runId} option="option-b" name={vodOptionName("option-b")} prefix="highlight-vod-thumbnail" chosen={review.chosenVodThumbnail === "option-b"} busy={busy !== ""} onChoose={() => chooseVodThumbnail("option-b")} />
                ) : null}
              </div>
            </div>
          ) : null}
        </details>
        <details className="more-disclosure">
          <summary>Advanced — Logo</summary>
          <button type="button" className="ghost" data-testid="highlight-thumbnail-logo" onClick={pickLogo}>Choose logo…</button>
          {logoPath ? <span className="count" data-testid="highlight-thumbnail-logo-name">{logoPath}</span> : null}
        </details>
        <button type="button" className="primary" data-testid="highlight-thumbnail-generate" disabled={busy !== ""} onClick={generateThumbnails}>
          {busy === "thumbnails" ? "Generating…" : "Generate thumbnails"}
        </button>
      </div>

      {review.state === "draft" ? (
        <button type="button" className="primary" data-testid="highlight-review-start" disabled={busy !== ""} onClick={() => run("start")}>
          {busy === "start" ? "Rendering previews…" : "Start review"}
        </button>
      ) : null}

      {poolRemoveConfirm ? (
        <ConfirmDialog
          title="Remove this run from the compilation pool?"
          message="This run's saved moments were copied for a future compilation, so removing them deletes those copied clips. It cannot be undone."
          confirmLabel="Remove saved moments"
          danger
          onConfirm={() => {
            setPoolRemoveConfirm(false);
            const bridge = api();
            if (!bridge?.highlightsPoolRemoveRun) return;
            setBusy("pool");
            void bridge.highlightsPoolRemoveRun(runId).then(loadPool).catch((err: unknown) => {
              setPoolError(plainIpcError(err, "The saved moments could not be removed."));
            }).finally(() => setBusy(""));
          }}
          onCancel={() => setPoolRemoveConfirm(false)}
        />
      ) : null}
    </section>
  );
}

export function HighlightsView({
  highlights,
  onSaveHighlights,
  onOpenThumbnailStyle,
  thumbnailStyleActive = { reel: false, vod: false },
}: {
  highlights: HighlightsSettings;
  onSaveHighlights: (patch: HighlightsPatch) => Promise<void>;
  /** Jump to Settings → Highlights; the publish flow never edits the style in place (#913 PR 2). */
  onOpenThumbnailStyle?: () => void;
  /** Which output types have a saved style profile, so the shortcut can note each one. */
  thumbnailStyleActive?: { reel: boolean; vod: boolean };
}) {
  const [now, setNow] = useState(() => Date.now());
  const [sources, setSources] = useState<HighlightsSourceListing | null>(null);
  const [showAllSources, setShowAllSources] = useState(false);
  const [sessions, setSessions] = useState<HighlightsSessionsListing | null>(null);
  const [sessionsError, setSessionsError] = useState("");
  const [startingSession, setStartingSession] = useState("");
  const [runs, setRuns] = useState<HighlightsRunView[] | null>(null);
  const [selectedSource, setSelectedSource] = useState("");
  const [chosenRunId, setChosenRunId] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<HighlightsCandidatesView | null>(null);
  const [selection, setSelection] = useState<HighlightsSelection | null>(null);
  const [selectionRunId, setSelectionRunId] = useState<string | null>(null);
  const [rejectedByRun, setRejectedByRun] = useState<Record<string, string[]>>({});
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [candidatesError, setCandidatesError] = useState("");
  const [candidatesErrorRunId, setCandidatesErrorRunId] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [starting, setStarting] = useState(false);
  const [cantrip, setCantrip] = useState<CantripStatus | null>(null);
  const [destination, setDestination] = useState<"pc" | "cantrip">("pc");
  const [hostedQuote, setHostedQuote] = useState<HostedQuoteView | null>(null);
  const [hostedPreparing, setHostedPreparing] = useState(false);
  const [hostedBusy, setHostedBusy] = useState(false);
  const [hostedError, setHostedError] = useState("");
  const [convertPreview, setConvertPreview] = useState<HostedConvertPreview | null>(null);
  const [convertBusy, setConvertBusy] = useState(false);
  const [convertError, setConvertError] = useState("");
  const [discardRunId, setDiscardRunId] = useState<string | null>(null);
  const [confirmSourceDelete, setConfirmSourceDelete] = useState(false);
  const [autoOfferOpen, setAutoOfferOpen] = useState(() => !highlights.autoPrepare && !highlights.autoPrepareOfferSeen);
  const [reelOfferOpen, setReelOfferOpen] = useState(false);
  const [saveNote, setSaveNote] = useState("");
  const [connections, setConnections] = useState<HighlightsConnectionSummary[] | null>(null);
  const [connectionsError, setConnectionsError] = useState("");
  const [setup, setSetup] = useState<TranscriptionSetupState | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupMessage, setSetupMessage] = useState("");
  const [setupFailure, setSetupFailure] = useState("");
  const [setupSettled, setSetupSettled] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [tokenNote, setTokenNote] = useState("");
  const [tokenBusy, setTokenBusy] = useState(false);
  const [proposal, setProposal] = useState<HighlightsProposal | null>(null);
  const [proposeError, setProposeError] = useState("");
  const [confirmScriptFallback, setConfirmScriptFallback] = useState(false);
  const [obs, setObs] = useState<ObsConnectionPublic | null>(null);
  // Door C (#753 MS-6): a multi-select layer over BOTH picker groups.
  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const [fileDurations, setFileDurations] = useState<Record<string, number>>({});
  const [startingCompilation, setStartingCompilation] = useState(false);
  const [compilationConfirm, setCompilationConfirm] = useState(false);
  // Doors A/B (#753 MS-6): the pool browser and its checked entries.
  const [poolMaterial, setPoolMaterial] = useState<PoolMaterial | null>(null);
  const [poolError, setPoolError] = useState("");
  const [poolChecked, setPoolChecked] = useState<string[]>([]);
  const [poolBusyId, setPoolBusyId] = useState("");
  const [poolVersion, setPoolVersion] = useState(0);
  const [poolDeleteConfirm, setPoolDeleteConfirm] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const folderInput = useRef<HTMLInputElement | null>(null);
  const selectedRunRef = useRef<string | null>(null);
  const selectionSeq = useRef(0);
  const autoOfferSeenSaved = useRef(false);
  const reelOfferHandled = useRef(false);

  // Each offer is shown at most once ever. Mark it seen as soon as it is
  // displayed; the local open flag keeps it on screen for this visit even
  // though the saved settings now say it has been seen.
  useEffect(() => {
    if (!autoOfferOpen || autoOfferSeenSaved.current || highlights.autoPrepareOfferSeen) return;
    autoOfferSeenSaved.current = true;
    void onSaveHighlights({ autoPrepareOfferSeen: true }).catch((err: unknown) => {
      setError(plainIpcError(err, "The offer could not be saved."));
    });
  }, [autoOfferOpen, highlights, onSaveHighlights]);

  // The automatic half of Highlights listens to OBS. Follow the live
  // connection state the same way Settings does: an initial read plus the
  // pushed app event, so the notice clears when OBS connects (#460).
  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let stop = false;
    const unsubscribe = bridge.onEvent((event) => {
      if (stop) return;
      if (event.type === "obs-connection") setObs(event.obs);
    });
    void bridge.obsConnection().then((next) => {
      if (!stop) setObs(next);
    }).catch(() => undefined);
    return () => {
      stop = true;
      unsubscribe();
    };
  }, []);

  // The hosted destination is offered only when Cantrip is linked and the plan
  // can run jobs. The server stays the authority; this just avoids a dead
  // control. A test bridge that predates the channel simply leaves it hidden.
  useEffect(() => {
    const bridge = api();
    if (!bridge?.cantripStatus) return;
    let stop = false;
    void bridge.cantripStatus().then((next) => {
      if (!stop) setCantrip(next);
    }).catch(() => undefined);
    return () => {
      stop = true;
    };
  }, []);

  // The hosted destination appears for any selection — files, past streams,
  // or a mix — when Cantrip is linked and the plan is entitled. The server
  // stays the authority; this just avoids a dead control.
  const cantripLinked = cantrip?.state === "linked" && cantrip.hostedJobsEntitled;
  const hasSelection = multiSelect
    ? selectedPaths.length + selectedSessionIds.length > 0
    : Boolean(selectedSource);
  const showDestination = Boolean(cantripLinked) && hasSelection;
  const hostedDestination = showDestination && destination === "cantrip" ? "cantrip" : "pc";

  // The Ask connections are read once per visit. A profile or key saved later is
  // picked up by the service on the next call; the next visit shows it here.
  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let cancelled = false;
    void bridge.highlightsConnections().then((rows) => {
      if (cancelled) return;
      setConnections(rows);
      setConnectionsError("");
    }).catch((err: unknown) => {
      if (cancelled) return;
      setConnections([]);
      setConnectionsError(plainIpcError(err, "The model connections could not be read."));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The transcription setup row (#655): local state read from main. Re-read
  // when the picker's model changes, because presence is per model.
  const readSetupState = useCallback(() => {
    const bridge = api();
    if (!bridge) return;
    // Optional chain: a test bridge may predate this channel, and the row just
    // stays empty rather than failing the page.
    void bridge.highlightsTranscriptionState?.().then(setSetup).catch(() => setSetup(null));
  }, []);

  useEffect(() => {
    readSetupState();
  }, [readSetupState, highlights.whisperModel]);

  /** The user's choice while it is still in the list; otherwise the newest run. */
  const selectedRunId = chosenRunId && runs?.some((run) => run.runId === chosenRunId)
    ? chosenRunId
    : (runs?.[0]?.runId ?? null);
  const setSelectedRunId = setChosenRunId;

  useEffect(() => {
    selectedRunRef.current = selectedRunId;
  }, [selectedRunId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // The setup invoke cannot stream, so the row reads the latest progress line
  // while it runs. The line is a plain sentence; nothing sensitive is here.
  useEffect(() => {
    if (!setupBusy) return;
    const bridge = api();
    if (!bridge) return;
    let cancelled = false;
    const tick = () => {
      void bridge.highlightsTranscriptionProgress?.().then((progress) => {
        if (!cancelled && progress.running && progress.message) setSetupMessage(progress.message);
      }).catch(() => undefined);
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [setupBusy]);

  /** Install the environment and fetch the selected model now, before any run. */
  const runSetup = useCallback(() => {
    const bridge = api();
    if (!bridge || setupBusy) return;
    setSetupBusy(true);
    setSetupFailure("");
    setSetupSettled("");
    setSetupMessage("Setting up transcription…");
    if (!bridge.highlightsTranscriptionSetup) {
      setSetupBusy(false);
      setSetupFailure("Transcription setup is not available in this build.");
      return;
    }
    void bridge.highlightsTranscriptionSetup().then((result) => {
      setSetupBusy(false);
      if (!result.ok) {
        setSetupFailure(result.message);
        return;
      }
      setSetupMessage("");
      setSetupSettled(result.alreadySetUp
        ? "Already set up — the transcription environment and model are on this computer."
        : "Setup complete — transcription is ready.");
      readSetupState();
    }).catch((err: unknown) => {
      setSetupBusy(false);
      setSetupFailure(plainIpcError(err, "Transcription setup failed."));
    });
  }, [readSetupState, setupBusy]);

  /** Save the token, or clear it when the field is submitted empty. */
  const saveToken = useCallback((value: string) => {
    const bridge = api();
    if (!bridge || tokenBusy) return;
    setTokenBusy(true);
    setTokenNote("");
    if (!bridge.highlightsTranscriptionToken) {
      setTokenBusy(false);
      setTokenNote("Saving a token is not available in this build.");
      return;
    }
    void bridge.highlightsTranscriptionToken(value).then((next) => {
      setTokenBusy(false);
      setSetup(next);
      setTokenDraft("");
      setTokenNote(next.hasToken ? "Token saved." : "Token cleared.");
    }).catch((err: unknown) => {
      setTokenBusy(false);
      setTokenNote(plainIpcError(err, "The token could not be saved."));
    });
  }, [tokenBusy]);

  const transcriptionStatus = setupBusy
    ? (setupMessage || "Setting up transcription…")
    : setupFailure
      ? `Failed: ${setupFailure}`
      : setupSettled
        ? setupSettled
        : setup?.envInstalled && setup.modelPresent
          ? "Ready"
          : "Not set up";

  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let cancelled = false;
    let timer = 0;
    const tick = () => {
      void bridge.highlightsListRuns().then((rows) => {
        if (cancelled) return;
        setRuns(rows);
        setListError("");
      }).catch((err: unknown) => {
        if (!cancelled) setListError(plainIpcError(err, "The runs could not be loaded."));
      });
    };
    tick();
    const schedule = () => {
      timer = window.setInterval(tick, document.visibilityState === "hidden" ? 5000 : 2000);
    };
    schedule();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const loadSources = useCallback(() => {
    const bridge = api();
    if (!bridge) return;
    void bridge.highlightsSources().then((listing) => {
      setSources(listing);
      setSelectedSource((current) => (listing.files.some((file) => file.path === current) ? current : ""));
    }).catch((err: unknown) => {
      setSources({ folder: highlights.sourceFolder, files: [], error: plainIpcError(err, "The recordings could not be listed.") });
    });
  }, [highlights.sourceFolder]);

  useEffect(() => {
    loadSources();
  }, [loadSources]);

  // The "Past streams" group (#443 CP-6). Read on open and on Refresh; a
  // failed read is a note, never a dead page.
  const loadSessions = useCallback(() => {
    const bridge = api();
    if (!bridge) return;
    const read = bridge.highlightsSessions;
    // An older preload has no sessions read. Resolve an empty listing instead
    // of crashing; the next app build supplies the real one.
    const listing: Promise<HighlightsSessionsListing> = typeof read === "function"
      ? read.call(bridge)
      : Promise.resolve({ clipsReady: true, sessions: [] });
    void listing.then((value) => {
      setSessionsError("");
      setSessions(value);
    }).catch((err: unknown) => {
      setSessions({ clipsReady: false, sessions: [] });
      setSessionsError(plainIpcError(err, "The past streams could not be listed."));
    });
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  // Probe selected recordings' lengths for the picker footer (budgeted in main).
  useEffect(() => {
    const bridge = api();
    if (!bridge?.highlightsSourceDurations || selectedPaths.length === 0) return;
    let cancelled = false;
    void bridge.highlightsSourceDurations(selectedPaths).then((durations) => {
      if (!cancelled) setFileDurations((current) => ({ ...current, ...durations }));
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedPaths]);

  // The pool browser's read model (Doors A/B).
  useEffect(() => {
    const bridge = api();
    if (!bridge?.highlightsPoolMaterial) return;
    let cancelled = false;
    void bridge.highlightsPoolMaterial().then((material) => {
      if (!cancelled) {
        setPoolMaterial(material);
        setPoolError("");
      }
    }).catch((err: unknown) => {
      if (!cancelled) setPoolError(plainIpcError(err, "The saved moments could not be read."));
    });
    return () => {
      cancelled = true;
    };
  }, [poolVersion]);

  const loadShortlist = useCallback((runId: string) => {
    const bridge = api();
    if (!bridge) return;
    setCandidatesError("");
    setCandidatesErrorRunId(null);
    setCandidates(null);
    setSelection(null);
    setProposal(null);
    setProposeError("");
    setSelectionRunId(runId);
    void Promise.all([
      bridge.highlightsCandidates(runId),
      bridge.highlightsSelection(runId),
      bridge.highlightsProposal?.(runId)?.catch(() => emptyProposal()) ?? Promise.resolve(emptyProposal()),
    ]).then(([view, saved, savedProposal]) => {
      if (selectedRunRef.current !== runId) return;
      setCandidates(view);
      setSelection(saved);
      setProposal(savedProposal ?? emptyProposal());
      setSelectionRunId(runId);
    }).catch((err: unknown) => {
      if (selectedRunRef.current !== runId) return;
      setCandidatesError(plainIpcError(err, "The shortlist could not be loaded."));
      setCandidatesErrorRunId(runId);
    });
  }, []);

  const noteReelRendered = useCallback(() => {
    if (reelOfferHandled.current || highlights.autoPrepare || highlights.reelBuildOfferSeen) return;
    reelOfferHandled.current = true;
    setReelOfferOpen(true);
    void onSaveHighlights({ reelBuildOfferSeen: true }).catch((err: unknown) => {
      setError(plainIpcError(err, "The offer could not be saved."));
    });
  }, [highlights, onSaveHighlights]);

  const selectedRun = runs?.find((run) => run.runId === selectedRunId) ?? null;
  const selectedStatus = selectedRun?.status;

  useEffect(() => {
    if (!selectedRunId || !selectedStatus || !FINISHED.has(selectedStatus)) return;
    const timer = window.setTimeout(() => loadShortlist(selectedRunId), 0);
    return () => window.clearTimeout(timer);
  }, [selectedRunId, selectedStatus, loadShortlist]);

  async function saveFolder(nextFolder: string): Promise<void> {
    const trimmed = nextFolder.trim();
    if (trimmed === highlights.sourceFolder) return;
    setShowAllSources(false);
    setSaveNote("Saving…");
    try {
      await onSaveHighlights({ sourceFolder: trimmed });
      setSaveNote("Saved");
    } catch (err) {
      setSaveNote("");
      setError(plainIpcError(err, "The folder could not be saved."));
    }
  }

  async function browse(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy("browse");
    setError("");
    try {
      const folder = await bridge.highlightsPickFolder();
      if (folder) {
        if (folderInput.current) folderInput.current.value = folder;
        await saveFolder(folder);
        loadSources();
      }
    } catch (err) {
      setError(plainIpcError(err, "That folder could not be chosen."));
    } finally {
      setBusy("");
    }
  }

  async function saveExportFolder(nextFolder: string): Promise<void> {
    const trimmed = nextFolder.trim();
    if (trimmed === highlights.exportFolder) return;
    setSaveNote("Saving…");
    try {
      await onSaveHighlights({ exportFolder: trimmed });
      setSaveNote("Saved");
    } catch (err) {
      setSaveNote("");
      setError(plainIpcError(err, "The export folder could not be saved."));
    }
  }

  async function savePreferences(nextText: string): Promise<void> {
    if (nextText === highlights.aiPreferences) return;
    setSaveNote("Saving…");
    try {
      await onSaveHighlights({ aiPreferences: nextText });
      setSaveNote("Saved");
    } catch (err) {
      setSaveNote("");
      setError(plainIpcError(err, "The AI preferences could not be saved."));
    }
  }

  function saveAutoDeleteIntermediates(next: boolean): void {
    void onSaveHighlights({ autoDeleteIntermediates: next }).catch((err: unknown) => {
      setError(plainIpcError(err, "The preview cleanup setting could not be saved."));
    });
  }

  function saveAutoDeleteSource(next: boolean): void {
    void onSaveHighlights({ autoDeleteSource: next }).catch((err: unknown) => {
      setError(plainIpcError(err, "The recording deletion setting could not be saved."));
    });
  }

  /** Clamp the typed day count into 0..365 and save only when it changed. */
  function saveRetention(raw: string, input: HTMLInputElement): void {
    const parsed = Number(raw);
    const saved = highlights.autoDeleteSourceRetentionDays;
    const next = raw.trim() === "" || !Number.isFinite(parsed)
      ? saved
      : Math.min(HIGHLIGHTS_AUTO_DELETE_RETENTION_MAX, Math.max(0, Math.trunc(parsed)));
    // Show the value that is actually saved, not the raw text that was typed.
    input.value = String(next);
    if (next === saved) return;
    void onSaveHighlights({ autoDeleteSourceRetentionDays: next }).catch((err: unknown) => {
      setError(plainIpcError(err, "The retention setting could not be saved."));
    });
  }

  /** Clamp the typed target minutes and save only when it changed (#753 MS-6). */
  function saveTargetDuration(raw: string, input: HTMLInputElement): void {
    const parsed = Number(raw);
    const saved = highlights.targetDurationMinutes;
    const next = raw.trim() === "" || !Number.isFinite(parsed)
      ? 0
      : Math.min(HIGHLIGHTS_TARGET_DURATION_MAX, Math.max(0, Math.trunc(parsed)));
    input.value = next > 0 ? String(next) : "";
    if (next === saved) return;
    void onSaveHighlights({ targetDurationMinutes: next }).catch((err: unknown) => {
      setError(plainIpcError(err, "The target duration could not be saved."));
    });
  }

  /** Clamp the typed lead-in skip and save only when it changed (#934). */
  function saveLeadInSkip(raw: string, input: HTMLInputElement): void {
    const parsed = Number(raw);
    const saved = highlights.leadInSkipSec;
    const next = raw.trim() === "" || !Number.isFinite(parsed)
      ? 0
      : Math.min(HIGHLIGHTS_LEAD_IN_SKIP_MAX, Math.max(0, Math.trunc(parsed)));
    input.value = next > 0 ? String(next) : "";
    if (next === saved) return;
    void onSaveHighlights({ leadInSkipSec: next }).catch((err: unknown) => {
      setError(plainIpcError(err, "The lead-in skip could not be saved."));
    });
  }

  async function browseExport(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy("browse-export");
    setError("");
    try {
      const folder = await bridge.highlightsPickFolder("export");
      if (folder) await saveExportFolder(folder);
    } catch (err) {
      setError(plainIpcError(err, "That folder could not be chosen."));
    } finally {
      setBusy("");
    }
  }

  function enableFromOffer(which: "auto" | "reel"): void {
    if (which === "auto") setAutoOfferOpen(false);
    else setReelOfferOpen(false);
    const seen = which === "auto" ? { autoPrepareOfferSeen: true } : { reelBuildOfferSeen: true };
    void onSaveHighlights({ autoPrepare: true, ...seen }).catch((err: unknown) => {
      setError(plainIpcError(err, "Auto-prepare could not be enabled."));
    });
  }

  function dismissOffer(which: "auto" | "reel"): void {
    if (which === "auto") setAutoOfferOpen(false);
    else setReelOfferOpen(false);
    const seen = which === "auto" ? { autoPrepareOfferSeen: true } : { reelBuildOfferSeen: true };
    void onSaveHighlights(seen).catch((err: unknown) => {
      setError(plainIpcError(err, "The offer could not be dismissed."));
    });
  }

  /**
   * Prepare a hosted run and show Cantrip's quote. Nothing uploads until the
   * person presses Start in the panel.
   */
  function startHosted(input: { recordings: string[]; sessions?: string[] }): void {
    const bridge = api();
    if (!bridge?.cantripPrepareHosted) return;
    setHostedPreparing(true);
    setError("");
    setHostedError("");
    void bridge.cantripPrepareHosted({
      recordings: input.recordings,
      ...(input.sessions && input.sessions.length > 0 ? { sessions: input.sessions } : {}),
    }).then((quote) => {
      setHostedPreparing(false);
      setHostedQuote(quote);
    }).catch((err: unknown) => {
      setHostedPreparing(false);
      setError(plainIpcError(err, "Cantrip could not quote this run."));
    });
  }

  /** Prepare a hosted run straight from checked saved moments (Wave 5.6). */
  function startHostedFromPool(): void {
    const bridge = api();
    if (!bridge?.cantripPrepareHosted || poolChecked.length === 0) return;
    setHostedPreparing(true);
    setError("");
    setHostedError("");
    void bridge.cantripPrepareHosted({ recordings: [], poolEntryIds: poolChecked }).then((quote) => {
      setHostedPreparing(false);
      setHostedQuote(quote);
    }).catch((err: unknown) => {
      setHostedPreparing(false);
      setPoolError(plainIpcError(err, "Cantrip could not quote these saved moments."));
    });
  }

  function confirmHosted(): void {
    const bridge = api();
    const quote = hostedQuote;
    if (!bridge?.cantripConfirmHosted || !quote) return;
    setHostedBusy(true);
    setHostedError("");
    void bridge.cantripConfirmHosted(quote.runId).then((run) => {
      setHostedBusy(false);
      setHostedQuote(null);
      setSelectedRunId(run.runId);
      setSelectedPaths([]);
      setSelectedSessionIds([]);
      setMultiSelect(false);
    }).catch((err: unknown) => {
      setHostedBusy(false);
      setHostedError(plainIpcError(err, "The hosted run could not be started."));
    });
  }

  function cancelHosted(): void {
    const bridge = api();
    const quote = hostedQuote;
    if (!quote) return;
    if (!bridge?.cantripAbandonHosted) {
      setHostedQuote(null);
      return;
    }
    setHostedBusy(true);
    void bridge.cantripAbandonHosted(quote.runId).then(() => {
      setHostedBusy(false);
      setHostedQuote(null);
    }).catch((err: unknown) => {
      setHostedBusy(false);
      setHostedQuote(null);
      setError(plainIpcError(err, "The prepared run could not be discarded."));
    });
  }

  function startRun(): void {
    const bridge = api();
    if (!bridge || !selectedSource) return;
    if (hostedDestination === "cantrip") {
      startHosted({ recordings: [selectedSource] });
      return;
    }
    setStarting(true);
    setError("");
    // The start resolves with the run's id as soon as the run is created; the
    // list poll shows and keeps the run current while it is still going, so the
    // page never waits on the full prep.
    void bridge.highlightsStartRun(selectedSource).then((runId) => {
      setStarting(false);
      setSelectedRunId(runId);
    }).catch((err: unknown) => {
      setStarting(false);
      setError(plainIpcError(err, "The analysis could not be started."));
    });
  }

  /**
   * Start a clip run from an archived past stream (#443 CP-6). It lands on the
   * new run the same way a recording start does. A session already pointing at
   * a live run is opened, never duplicated.
   */
  function startSession(session: HighlightsSessionRow): void {
    const bridge = api();
    if (!bridge) return;
    if (session.runId) {
      setSelectedRunId(session.runId);
      return;
    }
    setStartingSession(session.sessionId);
    setError("");
    void bridge.highlightsStartSession(session.sessionId).then((runId) => {
      setStartingSession("");
      setSelectedRunId(runId);
    }).catch((err: unknown) => {
      setStartingSession("");
      setError(plainIpcError(err, "The past stream could not be started."));
    });
  }

  /** Toggle one value in a selection list. */
  function toggleIn(list: readonly string[], value: string): string[] {
    return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
  }

  /** The selected past-stream rows, in picker order. */
  const selectedSessionRows = (sessions?.sessions ?? []).filter((session) => selectedSessionIds.includes(session.sessionId));
  const selectedVodIds = selectedSessionRows.map((session) => session.vodId).filter((vodId): vodId is string => Boolean(vodId));
  const duplicateVodSelected = new Set(selectedVodIds).size !== selectedVodIds.length;
  const selectedFootageSec = selectedPaths.reduce((total, filePath) => total + (fileDurations[filePath] ?? 0), 0)
    + selectedSessionRows.reduce((total, session) => total + (session.durationSec ?? 0), 0);
  const selectedStreamCount = selectedPaths.length + selectedSessionIds.length;

  /**
   * The Door C start: one confirmation states the scope plainly — stream
   * count, total footage, and, when past streams are included, that picked
   * moments become public clips on the user's channel that stay there and
   * that the app cannot delete.
   */
  function startCompilation(): void {
    const bridge = api();
    if (!bridge?.highlightsStartCompilation) return;
    if (hostedDestination === "cantrip") {
      setCompilationConfirm(false);
      startHosted({ recordings: selectedPaths, sessions: selectedSessionIds });
      return;
    }
    const input: CompilationStartInput = {
      recordings: selectedPaths,
      sessions: selectedSessionIds,
      ...(duplicateVodSelected ? { confirmDuplicateVod: true } : {}),
    };
    setStartingCompilation(true);
    setError("");
    void bridge.highlightsStartCompilation(input).then((runId) => {
      setStartingCompilation(false);
      setCompilationConfirm(false);
      setSelectedRunId(runId);
      setSelectedPaths([]);
      setSelectedSessionIds([]);
      setMultiSelect(false);
    }).catch((err: unknown) => {
      setStartingCompilation(false);
      setCompilationConfirm(false);
      setError(plainIpcError(err, "The compilation could not be started."));
    });
  }

  /** Assemble the checked pool entries through the same start door. */
  function startPoolCompilation(): void {
    const bridge = api();
    if (!bridge?.highlightsAssemble) return;
    setPoolBusyId("assemble");
    setError("");
    void bridge.highlightsAssemble({ entryIds: poolChecked }).then((runId) => {
      setPoolBusyId("");
      setPoolChecked([]);
      setSelectedRunId(runId);
      setPoolVersion((value) => value + 1);
    }).catch((err: unknown) => {
      setPoolBusyId("");
      setPoolError(plainIpcError(err, "The compilation could not be assembled."));
    });
  }

  function togglePoolChecked(poolId: string): void {
    setPoolChecked((current) => toggleIn(current, poolId));
  }

  function deletePoolEntry(poolId: string): void {
    const bridge = api();
    if (!bridge?.highlightsPoolDeleteEntry) return;
    const entryState = poolMaterial?.entries.find((state) => state.entry.poolId === poolId);
    const onCantrip = entryState?.cantrip?.shelf === "cantrip" || entryState?.cantrip?.shelf === "both";
    // The confirm names both shelves; the person confirms in-app, not through a
    // native dialog (the renderer keeps no window.confirm).
    if (onCantrip && poolDeleteConfirm !== poolId) {
      setPoolDeleteConfirm(poolId);
      return;
    }
    setPoolDeleteConfirm("");
    setPoolBusyId(poolId);
    void bridge.highlightsPoolDeleteEntry(poolId).then(() => {
      setPoolChecked((current) => current.filter((id) => id !== poolId));
      setPoolVersion((value) => value + 1);
    }).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "That saved moment could not be removed."));
    }).finally(() => setPoolBusyId(""));
  }

  function keepPoolEntry(poolId: string): void {
    const bridge = api();
    if (!bridge?.cantripPoolKeep) return;
    setPoolBusyId(poolId);
    setPoolError("");
    void bridge.cantripPoolKeep(poolId).then(() => {
      setPoolVersion((value) => value + 1);
    }).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "That moment could not be kept on Cantrip."));
      setPoolVersion((value) => value + 1);
    }).finally(() => setPoolBusyId(""));
  }

  function makePoolEntrySelfContained(poolId: string): void {
    const bridge = api();
    if (!bridge?.highlightsPoolMakeSelfContained) return;
    setPoolBusyId(poolId);
    void bridge.highlightsPoolMakeSelfContained(poolId).then(() => {
      setPoolVersion((value) => value + 1);
    }).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "That moment could not be made self-contained."));
    }).finally(() => setPoolBusyId(""));
  }

  function createPoolCollection(name: string): void {
    const bridge = api();
    if (!bridge?.highlightsPoolCreateCollection || !name.trim()) return;
    void bridge.highlightsPoolCreateCollection(name.trim()).then(() => setPoolVersion((value) => value + 1)).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "The collection could not be created."));
    });
  }

  function renamePoolCollection(collectionId: string, name: string): void {
    const bridge = api();
    if (!bridge?.highlightsPoolRenameCollection) return;
    void bridge.highlightsPoolRenameCollection(collectionId, name).then(() => setPoolVersion((value) => value + 1)).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "The collection could not be renamed."));
    });
  }

  function deletePoolCollection(collectionId: string): void {
    const bridge = api();
    if (!bridge?.highlightsPoolDeleteCollection) return;
    void bridge.highlightsPoolDeleteCollection(collectionId).then(() => setPoolVersion((value) => value + 1)).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "The collection could not be deleted."));
    });
  }

  function tagPoolEntry(poolId: string, collectionIds: string[]): void {
    const bridge = api();
    if (!bridge?.highlightsPoolSetEntryCollections) return;
    void bridge.highlightsPoolSetEntryCollections(poolId, collectionIds).then(() => setPoolVersion((value) => value + 1)).catch((err: unknown) => {
      setPoolError(plainIpcError(err, "That saved moment's collection tags could not be changed."));
    });
  }

  function orderByStreamDate(): void {
    const bridge = api();
    if (!bridge?.highlightsOrderByStreamDate || !selectedRunId) return;
    const runId = selectedRunId;
    setBusy("order");
    void bridge.highlightsOrderByStreamDate(runId).then((saved) => {
      if (selectedRunRef.current !== runId) return;
      setSelection(saved);
      setSelectionRunId(runId);
    }).catch((err: unknown) => {
      setError(plainIpcError(err, "The picks could not be ordered by stream date."));
    }).finally(() => setBusy(""));
  }

  function cancelRun(runId: string): void {
    const bridge = api();
    if (!bridge) return;
    setBusy(`cancel-${runId}`);
    setError("");
    void bridge.highlightsCancelRun(runId).then((run) => {
      setRuns((current) => current ? current.map((item) => (item.runId === run.runId ? run : item)) : current);
    }).catch((err: unknown) => {
      setError(plainIpcError(err, "That run could not be cancelled."));
    }).finally(() => setBusy(""));
  }

  /** Ask for the convert confirm's debited-counts data before showing the panel. */
  function openConvert(runId: string): void {
    const bridge = api();
    if (!bridge?.cantripConvertPreview) return;
    setConvertError("");
    setConvertBusy(true);
    void bridge.cantripConvertPreview(runId).then((preview) => {
      setConvertPreview(preview);
    }).catch((err: unknown) => {
      setError(plainIpcError(err, "That hosted run could not be converted."));
    }).finally(() => setConvertBusy(false));
  }

  function confirmConvert(): void {
    const bridge = api();
    const preview = convertPreview;
    if (!bridge?.cantripConvertHosted || !preview) return;
    setConvertBusy(true);
    setConvertError("");
    void bridge.cantripConvertHosted(preview.runId).then((run) => {
      setRuns((current) => current ? current.map((item) => (item.runId === run.runId ? run : item)) : current);
      setConvertPreview(null);
    }).catch((err: unknown) => {
      setConvertError(plainIpcError(err, "That hosted run could not be converted."));
    }).finally(() => setConvertBusy(false));
  }

  function retryRun(runId: string): void {
    const bridge = api();
    if (!bridge) return;
    setBusy(`retry-${runId}`);
    setError("");
    // As with start, the promise resolves when the resumed run finishes.
    void bridge.highlightsRetryRun(runId).then((run) => {
      setRuns((current) => current ? current.map((item) => (item.runId === run.runId ? run : item)) : current);
    }).catch((err: unknown) => {
      setError(plainIpcError(err, "That run could not be retried."));
    }).finally(() => setBusy(""));
  }

  function discardRun(runId: string): void {
    const bridge = api();
    if (!bridge) return;
    setBusy(`discard-${runId}`);
    setError("");
    void bridge.highlightsDiscardRun(runId).then(() => {
      setRuns((current) => current ? current.filter((item) => item.runId !== runId) : current);
      setChosenRunId((current) => (current === runId ? null : current));
    }).catch((err: unknown) => {
      setError(plainIpcError(err, "That run could not be discarded."));
    }).finally(() => setBusy(""));
  }

  function savePicks(runId: string, picks: HighlightPick[]): void {
    setSelection({ version: 1, picks, updatedAt: Date.now() });
    setSelectionRunId(runId);
    const bridge = api();
    if (!bridge) return;
    const seq = ++selectionSeq.current;
    void bridge.highlightsSaveSelection(runId, { picks }).then((saved) => {
      if (seq === selectionSeq.current) setSelection(saved);
    }).catch((err: unknown) => {
      setError(plainIpcError(err, "The picks could not be saved."));
    });
  }

  const activeCandidates = candidates && candidates.runId === selectedRunId ? candidates : null;
  const activeSelection = selectionRunId === selectedRunId ? selection : null;
  const activeCandidatesError = candidatesErrorRunId === selectedRunId ? candidatesError : "";
  const rejected = selectedRunId ? rejectedByRun[selectedRunId] ?? [] : [];
  const picks = activeSelection?.picks ?? [];
  const durationSec = activeCandidates?.durationSec ?? 0;
  const multiSource = (activeCandidates?.groups?.length ?? 0) > 1;
  const visibleCandidates = activeCandidates?.candidates.filter((candidate) => !rejected.includes(candidateRejectionKey(candidate, multiSource))) ?? [];
  const selectionTarget = resolveModelTarget(connections ?? [], highlights.selectionModel);
  const titlingTarget = resolveModelTarget(connections ?? [], highlights.titlingModel);
  const brains = {
    selection: brainFor(highlights, connections ?? [], "selection"),
    titling: brainFor(highlights, connections ?? [], "titling"),
  };
  // #938: the same shared decision the runner uses. In LLM-first mode the
  // script candidate list is neither generated nor shown; the model's picks
  // are the surface. A recorded script fallback switches this page back.
  const picking = decideHighlightsPicking({
    selectionBrain: brains.selection,
    sourceCount: selectedRun?.sourceCount ?? 1,
    scriptFallback: selectedRun?.scriptFallback === true,
  });
  const llmFirst = picking.mode === "llm";
  const obsNotice = highlightsObsNotice(obs);

  function proposeSelection(): void {
    const bridge = api();
    if (!bridge || !selectedRunId) return;
    const runId = selectedRunId;
    setBusy("propose");
    setProposeError("");
    // With the agent as the brain the step parks the run and lands nothing,
    // so there is no proposal to show; the run's own row carries the wait.
    void bridge.highlightsProposeSelection(runId).then((result) => {
      if ("parked" in result) return;
      if (selectedRunRef.current !== runId) return;
      setSelection(result.selection);
      setSelectionRunId(runId);
      setProposal(result.proposal);
    }).catch((err: unknown) => {
      if (selectedRunRef.current !== runId) return;
      setProposeError(plainIpcError(err, "The picks could not be proposed."));
    }).finally(() => {
      setBusy("");
    });
  }

  /**
   * The explicit script-picker fallback (#938). It runs only after the person
   * confirms; a failed model call never reaches for the script picker on its
   * own.
   */
  function useScriptPicker(): void {
    const bridge = api();
    if (!bridge || !selectedRunId) return;
    const runId = selectedRunId;
    setConfirmScriptFallback(false);
    setBusy("script-picker");
    setProposeError("");
    void bridge.highlightsRunScriptPicker(runId).then((view) => {
      setRuns((current) => current ? current.map((run) => (run.runId === runId ? view : run)) : current);
      loadShortlist(runId);
    }).catch((err: unknown) => {
      setError(plainIpcError(err, "The script picker could not run."));
    }).finally(() => {
      setBusy("");
    });
  }

  function pickCandidate(candidate: HighlightsCandidateView): void {
    if (!selectedRunId) return;
    savePicks(selectedRunId, toggleCandidate(candidate, picks, durationSec));
  }

  /** Replace an event candidate with its parts in this visit's working list (never on disk). */
  function splitCandidate(candidate: HighlightsCandidateView): void {
    const parts = candidate.parts ?? [];
    if (parts.length === 0) return;
    const key = candidateRejectionKey(candidate, multiSource);
    const base: HighlightsCandidateView = { ...candidate };
    delete base.parts;
    const replacements = parts.map((part) => ({ ...base, startSec: part.startSec, endSec: part.endSec }));
    const replace = (list: HighlightsCandidateView[]): HighlightsCandidateView[] => list.flatMap((item) =>
      candidateRejectionKey(item, multiSource) === key ? replacements : [item]);
    setCandidates((current) => current
      ? {
        ...current,
        candidates: replace(current.candidates),
        ...(current.groups ? { groups: current.groups.map((group) => ({ ...group, candidates: replace(group.candidates) })) } : {}),
      }
      : current);
  }

  function rejectCandidate(candidate: HighlightsCandidateView): void {
    if (!selectedRunId) return;
    const runId = selectedRunId;
    setRejectedByRun((current) => ({
      ...current,
      [runId]: [...(current[runId] ?? []), candidateRejectionKey(candidate, multiSource)],
    }));
    const at = pickIndexForCandidate(candidate, picks);
    if (at >= 0) savePicks(runId, picks.filter((_, index) => index !== at));
  }

  /** Remove exactly this pick; candidate-card Unpick keeps its overlap matching. */
  function removePick(index: number): void {
    if (!selectedRunId || index < 0 || index >= picks.length) return;
    savePicks(selectedRunId, picks.filter((_, at) => at !== index));
  }

  function movePick(index: number, direction: -1 | 1): void {
    if (!selectedRunId) return;
    savePicks(selectedRunId, reorderPick(picks, index, direction));
  }

  /** Move a pick to an arbitrary position, used when a drag crosses a source-group boundary. */
  function movePickTo(from: number, to: number): void {
    if (!selectedRunId || from === to || from < 0 || from >= picks.length) return;
    const next = [...picks];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
    savePicks(selectedRunId, next);
  }

  function nudge(index: number, edge: "start" | "end", deltaSec: number): void {
    if (!selectedRunId) return;
    savePicks(selectedRunId, picks.map((pick, at) => (at === index ? nudgePick(pick, edge, deltaSec, durationSec) : pick)));
  }

  // The source labels for grouped picks (#753 MS-6). A multi-source run's
  // candidate groups carry each source's own display name; a run whose
  // shortlist is not loaded falls back to the run row's source names.
  const sourceLabelByKey = new Map<string, string>();
  if (activeCandidates?.groups) {
    for (const group of activeCandidates.groups) sourceLabelByKey.set(group.key, group.name);
  } else if (selectedRun) {
    selectedRun.sourceNames.forEach((name, index) => sourceLabelByKey.set(`s${index + 1}`, name));
  }
  const multiPicks = (activeCandidates?.groups?.length ?? 0) > 1 || (selectedRun?.sourceCount ?? 1) > 1;
  const totalPickedSec = picks.reduce((total, pick) => total + Math.max(0, pick.endSec - pick.startSec), 0);
  const dominantSource = multiPicks && activeCandidates?.groups && activeCandidates.groups.length > 0
    ? activeCandidates.groups.reduce((best, group) => (group.pickedDurationSec > best.pickedDurationSec ? group : best), activeCandidates.groups[0])
    : null;
  const oneStreamDominant = Boolean(dominantSource && totalPickedSec > 0 && dominantSource.pickedDurationSec > totalPickedSec * 0.8);

  function pickRow(pick: HighlightPick, index: number, sourceLabel?: string) {
    return (
      <li
        key={`${index}-${pick.startSec}-${pick.sourceKey ?? ""}`}
        data-testid={`highlight-pick-${index}`}
        draggable={multiPicks}
        onDragStart={(event) => {
          event.dataTransfer.setData("text/plain", String(index));
        }}
        onDragOver={(event) => {
          if (multiPicks) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          const from = Number(event.dataTransfer.getData("text/plain"));
          if (Number.isInteger(from)) movePickTo(from, index);
        }}
      >
        <span>{index + 1}. {formatCandidateRange(pick.startSec, pick.endSec)}</span>
        {sourceLabel ? <span className="chip" data-testid={`highlight-pick-source-${index}`}>{sourceLabel}</span> : null}
        {reasonForPick(proposal, pick) ? <span className="form-note" data-testid={`highlight-pick-reason-${index}`}>{reasonForPick(proposal, pick)}</span> : null}
        <details className="more-disclosure">
          <summary>Adjust clip</summary>
          <div className="tts-item-actions">
            <button type="button" className="ghost" data-testid={`highlight-pick-up-${index}`} disabled={index === 0} onClick={() => movePick(index, -1)}>Up</button>
            <button type="button" className="ghost" data-testid={`highlight-pick-down-${index}`} disabled={index === picks.length - 1} onClick={() => movePick(index, 1)}>Down</button>
            <button type="button" className="ghost" data-testid={`highlight-pick-in-earlier-${index}`} onClick={() => nudge(index, "start", -5)}>In −5s</button>
            <button type="button" className="ghost" data-testid={`highlight-pick-in-later-${index}`} onClick={() => nudge(index, "start", 5)}>In +5s</button>
            <button type="button" className="ghost" data-testid={`highlight-pick-out-earlier-${index}`} onClick={() => nudge(index, "end", -5)}>Out −5s</button>
            <button type="button" className="ghost" data-testid={`highlight-pick-out-later-${index}`} onClick={() => nudge(index, "end", 5)}>Out +5s</button>
            <button type="button" className="ghost" data-testid={`highlight-pick-remove-${index}`} onClick={() => removePick(index)}>Remove</button>
          </div>
        </details>
      </li>
    );
  }

  // The source listing arrives newest first. The list opens on the newest few
  // files; "Show all" reveals the rest without touching the selection, which
  // is kept by path whether or not its row is currently drawn.
  const sourceFiles = sources?.files ?? [];
  const visibleSources = showAllSources ? sourceFiles : sourceFiles.slice(0, RECENT_RECORDINGS);

  return (
    <section className="panel tts-page" data-testid="highlights">
      <header className="panel-head">
        <h2>Highlights</h2>
      </header>
      <p className="form-note">Point Highlights at a recording. It transcribes it, scans the audio, and offers the moments worth cutting. A model is optional.</p>

      {obsNotice ? (
        <div className="banner" role="status" data-testid="highlights-obs-notice">
          <p>{obsNotice}</p>
        </div>
      ) : null}

      {autoOfferOpen ? (
        <div className="banner" role="status" data-testid="highlights-auto-prepare-offer">
          <p>Prepare highlights automatically when each recording stops?</p>
          <button type="button" className="primary" data-testid="highlights-auto-prepare-enable" onClick={() => enableFromOffer("auto")}>Enable</button>
          <button type="button" className="ghost" data-testid="highlights-auto-prepare-dismiss" onClick={() => dismissOffer("auto")}>Dismiss</button>
        </div>
      ) : null}

      {reelOfferOpen ? (
        <div className="banner" role="status" data-testid="highlights-reel-offer">
          <p>Your first reel is rendered. Prepare highlights automatically from now on?</p>
          <button type="button" className="primary" data-testid="highlights-reel-enable" onClick={() => enableFromOffer("reel")}>Enable</button>
          <button type="button" className="ghost" data-testid="highlights-reel-dismiss" onClick={() => dismissOffer("reel")}>Dismiss</button>
        </div>
      ) : null}

      {error ? (
        <div className="banner" role="status" data-testid="highlights-error">
          <p>{error}</p>
          <button type="button" className="ghost" onClick={() => setError("")}>Dismiss</button>
        </div>
      ) : null}

      <div className="settings-block" data-testid="highlights-settings">
        <label className="stacked-field" title="Point it at the folder where your recordings are.">
          Recordings folder
          <input
            key={highlights.sourceFolder}
            ref={folderInput}
            data-testid="highlights-folder"
            defaultValue={highlights.sourceFolder}
            placeholder="Choose the folder your recordings are in"
            onBlur={(event) => void saveFolder(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void saveFolder(event.currentTarget.value);
              }
            }}
          />
        </label>
        <button type="button" className="ghost" data-testid="highlights-browse" disabled={busy === "browse"} onClick={() => void browse()}>
          Browse…
        </button>
        <label className="stacked-field" title="Point it at where you want completed reels to save. A rendered reel is exported here as a bundle with its thumbnails and title options. The run's own files are copied, never moved.">
          Export folder
          <input
            key={highlights.exportFolder}
            data-testid="highlights-export-folder"
            defaultValue={highlights.exportFolder}
            placeholder="Choose where exported reels are copied"
            onBlur={(event) => void saveExportFolder(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void saveExportFolder(event.currentTarget.value);
              }
            }}
          />
        </label>
        <button type="button" className="ghost" data-testid="highlights-export-browse" disabled={busy === "browse-export"} onClick={() => void browseExport()}>
          Browse…
        </button>
        <details className="more-disclosure" data-testid="highlights-advanced">
          <summary>Advanced options</summary>
          <div className="highlight-advanced-group" data-testid="highlights-advanced-transcription">
            <h4>Transcription</h4>
            <label>
              Whisper model
              <select
                data-testid="highlights-model"
                value={highlights.whisperModel}
                onChange={(event) => {
                  const next = event.target.value === "base" ? "base" : "small";
                  // A failure belonged to the model that was selected; the new
                  // selection re-checks its own presence, so the settled line
                  // from the old model goes too.
                  setSetupFailure("");
                  setSetupSettled("");
                  void onSaveHighlights({ whisperModel: next }).catch((err: unknown) => {
                    setError(plainIpcError(err, "The model could not be saved."));
                  });
                }}
              >
                <option value="small">Small (better accuracy)</option>
                <option value="base">Base (faster)</option>
              </select>
            </label>
            <div data-testid="highlights-transcription-setup">
              <p className="form-note" data-testid="highlights-transcription-state">{transcriptionStatus}</p>
              <p className="form-note">
                Setup downloads the offline transcription environment and the selected model now, so a run never needs the network.
              </p>
              <button type="button" className="ghost" data-testid="highlights-transcription-run" disabled={setupBusy} onClick={runSetup}>
                {setupBusy ? "Setting up…" : "Set up transcription"}
              </button>
              <label className="stacked-field">
                Hugging Face token (optional)
                <input
                  type="password"
                  data-testid="highlights-hf-token"
                  value={tokenDraft}
                  autoComplete="off"
                  placeholder={setup?.hasToken ? "Token saved" : "Only needed for a gated or rate-limited download"}
                  onChange={(event) => setTokenDraft(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      saveToken(event.currentTarget.value);
                    }
                  }}
                />
              </label>
              <button type="button" className="ghost" data-testid="highlights-hf-token-save" disabled={tokenBusy} onClick={() => saveToken(tokenDraft)}>
                Save token
              </button>
              <button type="button" className="ghost" data-testid="highlights-hf-token-clear" disabled={tokenBusy || !setup?.hasToken} onClick={() => saveToken("")}>
                Clear token
              </button>
              {tokenNote ? <span className="count" data-testid="highlights-hf-token-note">{tokenNote}</span> : null}
            </div>
          </div>
          <div className="highlight-advanced-group" data-testid="highlights-advanced-automation">
            <h4>Automation</h4>
            <label className="check-row">
              <input
                type="checkbox"
                data-testid="highlights-auto-prepare"
                checked={highlights.autoPrepare}
                onChange={(event) => {
                  const next = event.currentTarget.checked;
                  void onSaveHighlights({ autoPrepare: next }).catch((err: unknown) => {
                    setError(plainIpcError(err, "The auto-prepare setting could not be saved."));
                  });
                }}
              />
              Prepare highlights automatically when a recording stops
            </label>
          </div>
          <div className="highlight-advanced-group" data-testid="highlights-advanced-auto-delete">
            <h4>Auto-delete after export</h4>
            <label
              className="check-row"
              title="These are the app's own scratch renders. They can be made again while the recording is kept."
            >
              <input
                type="checkbox"
                data-testid="highlights-auto-delete-intermediates"
                checked={highlights.autoDeleteIntermediates}
                onChange={(event) => saveAutoDeleteIntermediates(event.currentTarget.checked)}
              />
              Delete preview renders after export
            </label>
            <span className="form-note" data-testid="highlights-auto-delete-intermediates-note">
              These are the app's own scratch renders. They can be made again while the recording is kept.
            </span>
            <label
              className="check-row"
              title="The recording is the only full copy of the stream. Deleting it is permanent. The retention window is the time to re-cut before it goes."
            >
              <input
                type="checkbox"
                data-testid="highlights-auto-delete-source"
                checked={highlights.autoDeleteSource}
                onChange={(event) => {
                  const next = event.currentTarget.checked;
                  if (next) setConfirmSourceDelete(true);
                  else saveAutoDeleteSource(false);
                }}
              />
              Delete the source recording after export
            </label>
            <label
              className="stacked-field"
              title="The window lets a reel be re-cut before the source goes. 0 deletes as soon as the reel is exported."
            >
              Days to keep the recording after export
              <input
                key={highlights.autoDeleteSourceRetentionDays}
                type="number"
                min={0}
                max={HIGHLIGHTS_AUTO_DELETE_RETENTION_MAX}
                data-testid="highlights-auto-delete-retention"
                defaultValue={String(highlights.autoDeleteSourceRetentionDays)}
                onBlur={(event) => saveRetention(event.currentTarget.value, event.currentTarget)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    saveRetention(event.currentTarget.value, event.currentTarget);
                  }
                }}
              />
            </label>
            <span className="form-note" data-testid="highlights-auto-delete-retention-note">
              0 deletes as soon as the reel is exported. The window lets a reel be re-cut before the source goes.
            </span>
            <span className="form-note" data-testid="highlights-auto-delete-separate">
              These settings are separate: turning on preview cleanup never turns on recording deletion.
            </span>
          </div>
          <AiPreferencesField
            key={highlights.aiPreferences}
            value={highlights.aiPreferences}
            onSave={(nextText) => void savePreferences(nextText)}
          />
          <div className="highlight-advanced-group" data-testid="highlights-advanced-recording-start">
            <h4>Recording start</h4>
            <label className="stacked-field" title="Skip the head of a recording when the app cannot tell where the stream actually started. It excludes everything before this point from the picks.">
              Skip the start of the recording (seconds)
              <input
                key={highlights.leadInSkipSec}
                type="number"
                min={0}
                max={HIGHLIGHTS_LEAD_IN_SKIP_MAX}
                data-testid="highlights-lead-in-skip"
                defaultValue={highlights.leadInSkipSec > 0 ? String(highlights.leadInSkipSec) : ""}
                placeholder="No skip"
                onBlur={(event) => saveLeadInSkip(event.currentTarget.value, event.currentTarget)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    saveLeadInSkip(event.currentTarget.value, event.currentTarget);
                  }
                }}
              />
            </label>
            <span className="form-note">Zero or empty means no skip. When the app observed the stream go live, that real start wins over this setting.</span>
          </div>
          <div className="highlight-advanced-group" data-testid="highlights-advanced-target">
            <h4>Compilation target</h4>
            <label className="stacked-field" title="A soft target for a compilation reel's length. It never refuses a pick; the review shows over or under.">
              Target duration (minutes)
              <input
                key={highlights.targetDurationMinutes}
                type="number"
                min={0}
                max={HIGHLIGHTS_TARGET_DURATION_MAX}
                data-testid="highlights-target-duration-setting"
                defaultValue={highlights.targetDurationMinutes > 0 ? String(highlights.targetDurationMinutes) : ""}
                placeholder="No target"
                onBlur={(event) => saveTargetDuration(event.currentTarget.value, event.currentTarget)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    saveTargetDuration(event.currentTarget.value, event.currentTarget);
                  }
                }}
              />
            </label>
            <span className="form-note">Zero or empty means no target. A run can override it on the review.</span>
          </div>
          {connections === null || connectionsError ? null : (
            <ModelHelp
              connections={connections}
              highlights={highlights}
              brains={brains}
              onSave={onSaveHighlights}
              onError={setError}
            />
          )}
        </details>
        {connections === null ? (
          <p className="count" data-testid="highlights-model-loading">Reading the model connections…</p>
        ) : connectionsError ? (
          <p className="form-error" data-testid="highlights-model-error">{connectionsError}</p>
        ) : null}
        {saveNote ? <span className="count" data-testid="highlights-save-note">{saveNote}</span> : null}
      </div>

      <section className="dash-panel" data-testid="highlights-runs">
        <header className="dash-panel-head">
          <h3>Runs</h3>
        </header>
        {listError ? <p className="form-note" data-testid="highlights-list-error">{listError}</p> : null}
        {runs === null ? (
          <p className="count">Loading runs…</p>
        ) : runs.length === 0 ? (
          <p className="form-note" data-testid="highlights-no-runs">No analyses yet. Pick a recording below and start one.</p>
        ) : (
          <ul className="tts-list">
            {runs.map((run) => (
              <HighlightRunCard
                key={run.runId}
                run={run}
                selected={run.runId === selectedRunId}
                now={now}
                busy={busy === `cancel-${run.runId}` || busy === `retry-${run.runId}` || busy === `discard-${run.runId}`}
                onSelect={() => setSelectedRunId(run.runId)}
                onCancel={() => cancelRun(run.runId)}
                onRetry={() => retryRun(run.runId)}
                onDiscard={() => setDiscardRunId(run.runId)}
                onConvert={() => openConvert(run.runId)}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="dash-panel" data-testid="highlights-sources">
        <header className="dash-panel-head">
          <h3>Recordings</h3>
          <button
            type="button"
            className="ghost"
            data-testid="highlights-multi-select-toggle"
            aria-pressed={multiSelect}
            onClick={() => {
              setMultiSelect((current) => !current);
              setSelectedPaths([]);
              setSelectedSessionIds([]);
              setSelectedSource("");
            }}
          >
            {multiSelect ? "Select one stream" : "Select several streams"}
          </button>
          <button type="button" className="ghost" data-testid="highlights-refresh-sources" onClick={loadSources}>Refresh</button>
        </header>
        {!highlights.sourceFolder.trim() ? (
          <div data-testid="highlights-no-folder">
            <p className="form-note">Choose the folder your recordings are in. Highlights lists .mp4, .mkv, .mov, and .webm files there.</p>
            <p className="form-note" data-testid="highlights-record-guidance">Highlights builds reels from local recordings. Enable recording in OBS (Settings → Output → Recording) to capture your streams.</p>
          </div>
        ) : sources === null ? (
          <p className="count">Reading the folder…</p>
        ) : sources.error ? (
          <p className="form-note" data-testid="highlights-source-error">{sources.error}</p>
        ) : sources.files.length === 0 ? (
          <div data-testid="highlights-no-files">
            <p className="form-note">No recordings in that folder yet. Files ending in .mp4, .mkv, .mov, or .webm show up here.</p>
            <p className="form-note" data-testid="highlights-record-guidance">Highlights builds reels from local recordings. Enable recording in OBS (Settings → Output → Recording) to capture your streams.</p>
          </div>
        ) : (
          <>
            <ul className="hits">
              {visibleSources.map((file) => (
                <li key={file.path}>
                  <SourceRow
                    file={file}
                    selected={multiSelect ? selectedPaths.includes(file.path) : selectedSource === file.path}
                    multi={multiSelect}
                    onSelect={() => setSelectedSource(file.path)}
                    onToggle={() => setSelectedPaths((current) => toggleIn(current, file.path))}
                  />
                </li>
              ))}
            </ul>
            {sourceFiles.length > RECENT_RECORDINGS ? (
              <button
                type="button"
                className="ghost"
                data-testid="highlights-sources-toggle"
                aria-expanded={showAllSources}
                onClick={() => setShowAllSources((shown) => !shown)}
              >
                {showAllSources ? "Show fewer" : `Show all ${sourceFiles.length} recordings`}
              </button>
            ) : null}
            {!multiSelect ? (
              <>
                {showDestination ? (
                  <HighlightsDestination destination={hostedDestination} onChange={setDestination} />
                ) : null}
                <button
                  type="button"
                  className="primary"
                  data-testid="highlights-start"
                  disabled={!selectedSource || starting || hostedPreparing}
                  onClick={startRun}
                >
                  {starting || hostedPreparing ? "Starting…" : "Analyze recording"}
                </button>
                {!selectedSource ? <p className="form-note">Choose a recording above.</p> : null}
              </>
            ) : null}
          </>
        )}
      </section>

      <section className="dash-panel" data-testid="highlights-past-streams">
        <header className="dash-panel-head">
          <h3>Past streams</h3>
          <button type="button" className="ghost" data-testid="highlights-refresh-sessions" onClick={loadSessions}>Refresh</button>
        </header>
        <p className="form-note" data-testid="highlights-past-streams-limits">
          Running highlights from a past stream creates public clips on your Twitch channel. Those clips stay on your channel — they&apos;re yours, and most people keep them. The app can&apos;t delete clips once they&apos;re made, and only landscape streams work for now.
        </p>
        {sessionsError ? (
          <p className="form-note" data-testid="highlights-past-streams-error">{sessionsError}</p>
        ) : sessions === null ? (
          <p className="count">Reading past streams…</p>
        ) : !sessions.clipsReady ? (
          <p className="form-note" data-testid="highlights-past-streams-reconnect">
            Connect Twitch with permission to make clips to start one. In Settings → Accounts, log in again for clips; everything else still works.
          </p>
        ) : sessions.sessions.length === 0 ? (
          <p className="form-note" data-testid="highlights-past-streams-empty">
            No past streams are archived yet. A stream you run on this computer is saved here when it ends.
          </p>
        ) : (
          <ul className="hits">
            {sessions.sessions.map((session) => (
              <PastStreamRow
                key={session.sessionId}
                session={session}
                busy={startingSession === session.sessionId}
                multi={multiSelect}
                selected={selectedSessionIds.includes(session.sessionId)}
                onStart={() => startSession(session)}
                onOpen={() => startSession(session)}
                onToggle={() => setSelectedSessionIds((current) => toggleIn(current, session.sessionId))}
              />
            ))}
          </ul>
        )}
      </section>

      {multiSelect ? (
        <div className="dash-panel" data-testid="highlights-picker-footer">
          <p className="form-note">
            {selectedStreamCount} stream{selectedStreamCount === 1 ? "" : "s"} selected · about {formatFootage(selectedFootageSec)} of footage
          </p>
          {duplicateVodSelected ? (
            <p className="form-error" data-testid="highlights-duplicate-vod-warning">
              This stream appears twice. The same moments would be offered once, and its clips would be fetched under both sources.
            </p>
          ) : null}
          {showDestination ? (
            <HighlightsDestination destination={hostedDestination} onChange={setDestination} />
          ) : null}
          <button
            type="button"
            className="primary"
            data-testid="highlights-start-compilation"
            disabled={selectedStreamCount === 0 || startingCompilation || hostedPreparing}
            onClick={() => {
              if (hostedDestination === "cantrip") startHosted({ recordings: selectedPaths, sessions: selectedSessionIds });
              else setCompilationConfirm(true);
            }}
          >
            {startingCompilation || hostedPreparing ? "Starting…" : "Start compilation"}
          </button>
        </div>
      ) : null}

      <PoolBrowser
        material={poolMaterial}
        error={poolError}
        checked={poolChecked}
        busy={poolBusyId}
        onRefresh={() => setPoolVersion((value) => value + 1)}
        onToggle={togglePoolChecked}
        onStart={startPoolCompilation}
        onStartHosted={startHostedFromPool}
        hostedAvailable={cantripLinked}
        hostedBusy={hostedPreparing}
        onDelete={deletePoolEntry}
        onSelfContained={makePoolEntrySelfContained}
        onKeep={keepPoolEntry}
        deleteConfirmId={poolDeleteConfirm}
        onCancelDelete={() => setPoolDeleteConfirm("")}
        onCreateCollection={createPoolCollection}
        onRenameCollection={renamePoolCollection}
        onDeleteCollection={deletePoolCollection}
        onTagEntry={tagPoolEntry}
      />

      <section className="dash-panel" data-testid="highlights-shortlist">
        <header className="dash-panel-head">
          <h3>Moments</h3>
        </header>
        {!selectedRun ? (
          <p className="form-note">Choose a run to see its moments.</p>
        ) : selectedRun.status === "running" ? (
          <p className="form-note" data-testid="highlights-running-note">
            The analysis is on the {HIGHLIGHT_STEP_LABELS[selectedRun.step].toLowerCase()} step. The moments appear when it finishes.
          </p>
        ) : selectedRun.status === "failed" ? (
          <p className="form-note" data-testid="highlights-failed-note">
            Moments are the clips a finished run picks out. This run didn&apos;t finish, so there are none yet — the failure and Retry are on the run above.
          </p>
        ) : selectedRun.status === "interrupted" || selectedRun.status === "cancelled" ? (
          <p className="form-note" data-testid="highlights-stopped-note">
            {selectedRun.status === "cancelled"
              ? "This run was cancelled. Moments are the clips a finished run picks out, so there are none for it."
              : "Moments are the clips a finished run picks out. This run was interrupted before it finished, so there are none yet — Retry is on the run above."}
          </p>
        ) : activeCandidatesError ? (
          <div className="banner" role="status" data-testid="highlights-candidates-error">
            <p>{activeCandidatesError}</p>
            <button type="button" className="ghost" onClick={() => selectedRunId && loadShortlist(selectedRunId)}>Try again</button>
          </div>
        ) : activeCandidates === null ? (
          <p className="count">Loading the shortlist…</p>
        ) : !llmFirst && activeCandidates.candidates.length === 0 ? (
          <div className="alerts-empty" data-testid="highlights-quiet">
            <strong>This stream was quiet.</strong>
            <p className="form-note">No moments stood out enough to cut. That is a result, not an error — pick another recording or choose a different model and run it again.</p>
            <p className="form-note" data-testid="highlights-guidance-recording">A local recording is the best-quality source for reels.</p>
            <p className="form-note" data-testid="highlights-guidance-delete">The recording can be deleted once the reel is made — by hand, or automatically with the Auto-delete setting in Advanced options.</p>
          </div>
        ) : (
          <>
            {brains.selection === "model" && selectionTarget.connection?.hasKey ? (
              <div className="tts-item-actions">
                <button type="button" className="primary" data-testid="highlights-propose-picks" disabled={busy !== ""} onClick={proposeSelection}>
                  {busy === "propose" ? "Asking the model…" : "Propose picks with model"}
                </button>
              </div>
            ) : null}
            {brains.selection === "agent" ? (
              <div className="tts-item-actions" data-testid="highlights-agent-selection">
                <button type="button" className="primary" data-testid="highlights-propose-picks-with-agent" disabled={busy !== ""} onClick={proposeSelection}>
                  {busy === "propose" ? "Handing over…" : "Propose picks with agent"}
                </button>
                {waitingSince(selectedRun?.awaitingAgent, "selection") !== null ? (
                  <p className="form-note" data-testid="highlights-awaiting-selection">
                    Waiting for your agent to choose the picks since {formatWhen(waitingSince(selectedRun?.awaitingAgent, "selection") ?? 0)}. Change Selection's brain in Brains and model help to stop waiting.
                  </p>
                ) : null}
              </div>
            ) : null}
            {brains.selection === "none" && connections !== null ? <p className="form-note" data-testid="highlights-selection-none">Selection is set to none: pick the moments by hand, or choose a model or your agent for it in Brains and model help.</p> : null}
            {proposeError ? <p className="form-error" data-testid="highlights-propose-error">{proposeError}</p> : null}
            {llmFirst && proposeError ? (
              <div className="banner" role="status" data-testid="highlights-script-fallback">
                <p>
                  The model did not pick, so the run is waiting and nothing was changed. Try the model again when
                  the connection is back. If your provider is having problems, you can deliberately run the built-in
                  script picker instead; it does not use your model.
                </p>
                <button
                  type="button"
                  className="ghost"
                  data-testid="highlights-script-fallback-run"
                  disabled={busy !== ""}
                  onClick={() => setConfirmScriptFallback(true)}
                >
                  Run the script picker instead
                </button>
              </div>
            ) : null}
            {picks.length === 0 ? (
              <p className="form-note" data-testid="highlights-no-picks">
                {llmFirst
                  ? "No picks yet. Ask the model to pull the moments straight from the transcript."
                  : "No picks yet. Pick the moments worth cutting below."}
              </p>
            ) : null}
            {!llmFirst && activeCandidates?.groups && activeCandidates.groups.length > 1 ? (
              activeCandidates.groups.map((group) => (
                <CandidateGroupSection
                  key={group.key}
                  group={group}
                  picks={picks}
                  rejected={rejected}
                  multiSource={multiSource}
                  expanded={expandedGroups[group.key] === true}
                  onToggleExpand={() => setExpandedGroups((current) => ({ ...current, [group.key]: !current[group.key] }))}
                  onPick={pickCandidate}
                  onReject={rejectCandidate}
                  onSplit={splitCandidate}
                />
              ))
            ) : (
              <ul className="tts-list">
                {visibleCandidates.map((candidate) => (
                  <HighlightCandidateCard
                    key={`${candidate.startSec}-${candidate.endSec}`}
                    candidate={candidate}
                    picked={pickIndexForCandidate(candidate, picks) >= 0}
                    durationSec={durationSec}
                    onPick={() => pickCandidate(candidate)}
                    onReject={() => rejectCandidate(candidate)}
                    onSplit={() => splitCandidate(candidate)}
                  />
                ))}
              </ul>
            )}
            {!llmFirst && activeCandidates?.groups && activeCandidates.groups.length > 1
              ? !activeCandidates.groups.some((group) => group.candidates.some((candidate) => !rejected.includes(candidateRejectionKey(candidate, multiSource))))
                ? (
                  <div className="alerts-empty" data-testid="highlights-all-rejected">
                    <p className="form-note">Every card was rejected.</p>
                    <button
                      type="button"
                      className="ghost"
                      data-testid="highlights-reset-rejections"
                      onClick={() => {
                        if (!selectedRunId) return;
                        const runId = selectedRunId;
                        setRejectedByRun((current) => ({ ...current, [runId]: [] }));
                      }}
                    >
                      Show them again
                    </button>
                  </div>
                ) : null
              : !llmFirst && visibleCandidates.length === 0 ? (
                <div className="alerts-empty" data-testid="highlights-all-rejected">
                  <p className="form-note">Every card was rejected.</p>
                  <button
                    type="button"
                    className="ghost"
                    data-testid="highlights-reset-rejections"
                    onClick={() => {
                      if (!selectedRunId) return;
                      const runId = selectedRunId;
                      setRejectedByRun((current) => ({ ...current, [runId]: [] }));
                    }}
                  >
                    Show them again
                  </button>
                </div>
              ) : null}
            {picks.length > 0 ? (
              <div data-testid="highlight-picks">
                <header className="dash-panel-head">
                  <p className="dash-slot-label">Picks · {picks.length}</p>
                  <span className="count" data-testid="highlight-picks-duration">Total {formatDuration(totalPickedSec)}</span>
                  {oneStreamDominant ? (
                    <span className="form-note" data-testid="highlight-picks-dominance-note">Over 80% of the reel comes from one stream.</span>
                  ) : null}
                  {multiPicks ? (
                    <button type="button" className="ghost" data-testid="highlight-order-by-date" disabled={busy === "order"} onClick={orderByStreamDate}>
                      {busy === "order" ? "Ordering…" : "Order by stream date"}
                    </button>
                  ) : null}
                </header>
                {proposal?.selection ? (
                  <p className="form-note" data-testid="highlights-proposal-source">
                    {proposal.selection.agent
                      ? `Proposed by your agent ("${proposal.selection.connectionLabel}"). Edit the picks as you like.`
                      : `Proposed with ${proposal.selection.connectionLabel} · ${proposal.selection.model}. Edit the picks as you like.`}
                  </p>
                ) : null}
                {multiPicks && activeCandidates?.groups ? (
                  activeCandidates.groups.map((group) => {
                    const indices = picks
                      .map((pick, index) => ({ pick, index }))
                      .filter((item) => normalizeSourceKey(item.pick.sourceKey) === group.key);
                    return (
                      <details key={group.key} open className="more-disclosure" data-testid={`highlight-picks-group-${group.key}`}>
                        <summary>
                          {group.name} · {indices.length} pick{indices.length === 1 ? "" : "s"} · {formatDuration(group.pickedDurationSec)}
                        </summary>
                        {indices.length > 0 ? (
                          <ol className="tts-list">
                            {indices.map((item) => pickRow(item.pick, item.index, group.name))}
                          </ol>
                        ) : (
                          <p className="form-note">No picks from this stream yet.</p>
                        )}
                      </details>
                    );
                  })
                ) : (
                  <ol className="tts-list">
                    {picks.map((pick, index) => pickRow(pick, index))}
                  </ol>
                )}
              </div>
            ) : null}
            <p className="form-note">Picks save as you change them.</p>
          </>
        )}
      </section>

      {selectedRunId && picks.length > 0 ? (
        <HighlightReviewSection
          key={selectedRunId}
          runId={selectedRunId}
          runView={selectedRun}
          noTranscript={selectedRun?.noTranscript === true}
          proposal={proposal}
          onProposal={setProposal}
          canDraftTitles={Boolean(titlingTarget.connection?.hasKey) && brains.titling === "model"}
          canDraftTitlesWithAgent={brains.titling === "agent"}
          exportFolder={highlights.exportFolder}
          onRendered={noteReelRendered}
          onOpenThumbnailStyle={onOpenThumbnailStyle}
          thumbnailStyleActive={thumbnailStyleActive}
        />
      ) : null}

      {confirmScriptFallback ? (
        <ConfirmDialog
          title="Run the script picker instead?"
          message="The model did not pick. This runs the built-in script picker for this run: it makes the usual candidate list from audio and chat signals and does not use your model. Your current picks stay as they are until you choose from the candidates."
          confirmLabel={busy === "script-picker" ? "Running…" : "Run the script picker"}
          danger
          onConfirm={useScriptPicker}
          onCancel={() => setConfirmScriptFallback(false)}
        />
      ) : null}

      {compilationConfirm ? (
        <ConfirmDialog
          title="Start this compilation?"
          message={`${selectedStreamCount} stream${selectedStreamCount === 1 ? "" : "s"} · about ${formatFootage(selectedFootageSec)} of footage.${selectedSessionIds.length > 0 ? " Picked moments from past streams create public clips on your Twitch channel. They stay there — they're yours, and most people keep them. The app can't delete them once they're made, and only landscape streams work for now." : ""}${duplicateVodSelected ? " This stream appears twice; confirm to include both copies." : ""}`}
          confirmLabel={startingCompilation ? "Starting…" : "Start compilation"}
          onConfirm={startCompilation}
          onCancel={() => setCompilationConfirm(false)}
        />
      ) : null}

      {discardRunId ? (
        <ConfirmDialog
          title="Discard this run?"
          message="This removes the run's transcript, shortlist, previews, and rendered files. It cannot be undone."
          confirmLabel="Discard"
          danger
          onConfirm={() => {
            const runId = discardRunId;
            setDiscardRunId(null);
            discardRun(runId);
          }}
          onCancel={() => setDiscardRunId(null)}
        />
      ) : null}

      {hostedQuote ? (
        <HostedQuotePanel
          quote={hostedQuote}
          busy={hostedBusy}
          error={hostedError}
          onStart={confirmHosted}
          onCancel={cancelHosted}
        />
      ) : null}
      {convertPreview ? (
        <HostedConvertPanel
          preview={convertPreview}
          busy={convertBusy}
          error={convertError}
          onConfirm={confirmConvert}
          onCancel={() => {
            setConvertPreview(null);
            setConvertError("");
          }}
        />
      ) : null}
      {confirmSourceDelete ? (
        <ConfirmDialog
          title="Delete the source recording after export?"
          message="The recording is the only full copy of your stream. Deleting it is permanent. The retention window below is the time to re-cut before it goes."
          confirmLabel="Delete after export"
          danger
          onConfirm={() => {
            setConfirmSourceDelete(false);
            saveAutoDeleteSource(true);
          }}
          onCancel={() => setConfirmSourceDelete(false)}
        />
      ) : null}
    </section>
  );
}
