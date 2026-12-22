import { useCallback, useEffect, useRef, useState } from "react";
import type { HighlightsRunView, HighlightsSettings, HighlightsSourceFile, HighlightsSourceListing } from "../../shared/highlights";
import { HIGHLIGHT_HEARTBEAT_STALE_MS, HIGHLIGHT_STEP_LABELS } from "../../shared/highlights";
import {
  candidateBadges,
  formatCandidateRange,
  type HighlightsCandidateView,
  type HighlightsCandidatesView,
} from "../../shared/highlights-candidates";
import {
  nudgePick,
  pickIndexForCandidate,
  reorderPick,
  toggleCandidate,
  type HighlightPick,
  type HighlightsSelection,
} from "../../shared/highlights-selection";
import type { HighlightsReviewView } from "../../shared/highlights-review";
import { plainIpcError } from "../../shared/ipc-error";
import { api } from "../api";
import { ConfirmDialog } from "./ConfirmDialog";

const STATUS_LABELS: Record<HighlightsRunView["status"], string> = {
  running: "Running",
  success: "Done",
  partial: "Partial",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
};

const FINISHED = new Set<HighlightsRunView["status"]>(["success", "partial"]);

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

function formatWhen(at: number): string {
  try {
    return new Date(at).toLocaleString();
  } catch {
    return "";
  }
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

/** One source file row. Clicking it chooses the recording the next run analyzes. */
function SourceRow({ file, selected, onSelect }: { file: HighlightsSourceFile; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      className={selected ? "highlight-source on" : "highlight-source"}
      data-testid={`highlight-source-${file.name}`}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <strong>{file.name}</strong>
      <span>{formatSize(file.sizeBytes)} · {formatWhen(file.modifiedAt)}</span>
      {file.hasSignals ? (
        <span className="highlight-badge signals" data-testid={`highlight-signals-${file.name}`}>Session signals</span>
      ) : null}
    </button>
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
}: {
  run: HighlightsRunView;
  selected: boolean;
  now: number;
  busy: boolean;
  onSelect: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const running = run.status === "running";
  const stalled = running && now - run.heartbeat > HIGHLIGHT_HEARTBEAT_STALE_MS;
  const ageSec = Math.max(0, Math.round((now - run.heartbeat) / 1000));
  const failedStep = run.report?.status === "failed" ? run.report.failedStep : undefined;
  const retryable = run.status === "failed" || run.status === "interrupted";
  return (
    <li className={selected ? "highlight-run on" : "highlight-run"}>
      <button type="button" className="highlight-run-main" aria-pressed={selected} onClick={onSelect}>
        <strong>{baseName(run.sourcePath)}</strong>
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
        {running && run.stepDetail ? <span className="form-note">{run.stepDetail}</span> : null}
        {run.report ? (
          <span className="form-note" data-testid={`highlight-report-${run.runId}`}>{run.report.summary}</span>
        ) : null}
        {failedStep ? (
          <span className="form-error" data-testid={`highlight-failure-${run.runId}`}>
            {HIGHLIGHT_STEP_LABELS[failedStep]}: {run.report?.reason || "The step failed."}
          </span>
        ) : null}
      </button>
      <div className="highlight-run-actions">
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
}: {
  candidate: HighlightsCandidateView;
  picked: boolean;
  onPick: () => void;
  onReject: () => void;
}) {
  const badges = candidateBadges(candidate.reasons);
  const image = candidate.thumbnail ? bytesToDataUrl(candidate.thumbnail) : "";
  const key = Math.round(candidate.startSec);
  return (
    <article className={picked ? "highlight-card picked" : "highlight-card"} data-testid="highlight-candidate">
      {image ? <img className="highlight-thumb" src={image} alt="" /> : <div className="highlight-thumb none" aria-hidden="true" />}
      <div className="highlight-card-body">
        <header>
          <strong>{formatCandidateRange(candidate.startSec, candidate.endSec)}</strong>
          <span className="count">Score {candidate.score.toFixed(2)}</span>
        </header>
        {badges.length > 0 ? (
          <div className="highlight-badges">
            {badges.map((badge) => (
              <span key={badge.id} className={`highlight-badge ${badge.id}`} data-testid={`candidate-badge-${badge.id}`}>
                {badge.label}
              </span>
            ))}
          </div>
        ) : null}
        <p className="highlight-excerpt">{candidate.transcript || "No transcript here."}</p>
        <div className="highlight-card-actions">
          <button
            type="button"
            className={picked ? "primary" : "ghost"}
            data-testid={`candidate-pick-${key}`}
            onClick={onPick}
          >
            {picked ? "Unpick" : "Pick"}
          </button>
          <button type="button" className="ghost" data-testid={`candidate-reject-${key}`} onClick={onReject}>
            Reject
          </button>
        </div>
      </div>
    </article>
  );
}

/** One preview segment, fetched as bytes and played through a blob URL. */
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

/** One thumbnail option, fetched as bytes and shown as an image. */
function ThumbnailOption({ runId, option, name, chosen, busy, onChoose }: {
  runId: string;
  option: "option-a" | "option-b";
  name: string;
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
    <div className="highlight-thumbnail-option" data-testid={`highlight-thumbnail-${option}`}>
      {src ? <img className="highlight-thumb" src={src} alt="" /> : <div className="highlight-thumb none" aria-hidden="true" />}
      <button type="button" className={chosen ? "primary" : "ghost"} data-testid={`highlight-thumbnail-choose-${option}`} disabled={busy} onClick={onChoose}>
        {chosen ? "Chosen" : "Choose"}
      </button>
    </div>
  );
}

/** The review/approval surface for a run that has picks. */
function HighlightReviewSection({ runId, onRendered }: { runId: string; onRendered?: () => void }) {
  const [review, setReview] = useState<HighlightsReviewView | null>(null);
  const [reviewError, setReviewError] = useState("");
  const [busy, setBusy] = useState("");
  const [reelLine, setReelLine] = useState("");
  const [vodLine, setVodLine] = useState("");
  const [logoPath, setLogoPath] = useState("");

  const apply = useCallback((view: HighlightsReviewView) => {
    setReview(view);
    setReelLine(view.reelTitleLine);
    setVodLine(view.vodTitleLine);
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

  useEffect(() => {
    if (review?.state === "rendered") onRendered?.();
  }, [review?.state, onRendered]);

  function run(action: "start" | "approve" | "reject" | "render"): void {
    const bridge = api();
    if (!bridge) return;
    setBusy(action);
    setReviewError("");
    const call = action === "start"
      ? bridge.highlightsReviewStart(runId)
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
    void bridge.highlightsThumbnailGenerate(runId, { reelTitleLine: reelLine, vodTitleLine: vodLine, logoPath }).then(apply).catch((err: unknown) => {
      setReviewError(plainIpcError(err, "The thumbnails could not be generated."));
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

  function pickLogo(): void {
    const bridge = api();
    if (!bridge) return;
    void bridge.pickMediaFile("image").then((file) => {
      if (file) setLogoPath(file);
    }).catch(() => undefined);
  }

  if (!review) {
    return <p className="count" data-testid="highlight-review-loading">Loading the review…</p>;
  }

  const stateLabel: Record<HighlightsReviewView["state"], string> = {
    draft: "Draft — pick and preview before approving.",
    "in-review": "In review — approve or reject the cut.",
    approved: "Approved — rendering the reel.",
    rendered: "Rendered.",
  };

  const optionA = review.thumbnails["option-a"];
  const optionB = review.thumbnails["option-b"];

  return (
    <section className="highlight-review" data-testid="highlight-review">
      <header className="highlight-section-head">
        <h3>Review</h3>
        <span className="count" data-testid="highlight-review-state">{stateLabel[review.state]}</span>
      </header>

      {reviewError ? <p className="form-error" data-testid="highlight-review-error">{reviewError}</p> : null}

      {review.state === "draft" ? (
        <button type="button" className="primary" data-testid="highlight-review-start" disabled={busy !== ""} onClick={() => run("start")}>
          {busy === "start" ? "Rendering previews…" : "Start review"}
        </button>
      ) : null}

      {review.previews.length > 0 ? (
        <div className="highlight-previews" data-testid="highlight-previews">
          {review.previews.map((name) => <ReviewPreview key={name} runId={runId} name={name} />)}
        </div>
      ) : null}

      {review.reviewError ? <p className="form-error">{review.reviewError}</p> : null}
      {review.renderError ? <p className="form-error">{review.renderError}</p> : null}

      {review.state === "in-review" ? (
        <div className="highlight-review-actions">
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

      {review.state === "rendered" && review.outputs ? (
        <div className="highlight-review-outputs" data-testid="highlight-review-outputs">
          <h4>Final outputs</h4>
          {review.outputs.reel ? (
            <p data-testid="highlight-review-output-reel">Reel: {review.outputs.reel}</p>
          ) : null}
        </div>
      ) : null}

      <div className="highlight-thumbnails" data-testid="highlight-thumbnails">
        <h4>Thumbnails</h4>
        <label>
          Reel title
          <input data-testid="highlight-thumbnail-title-reel" value={reelLine} onChange={(event) => setReelLine(event.currentTarget.value)} />
        </label>
        <label>
          VOD title
          <input data-testid="highlight-thumbnail-title-vod" value={vodLine} onChange={(event) => setVodLine(event.currentTarget.value)} />
        </label>
        <div className="highlight-thumbnail-logo">
          <button type="button" className="ghost" data-testid="highlight-thumbnail-logo" onClick={pickLogo}>Choose logo…</button>
          {logoPath ? <span className="count" data-testid="highlight-thumbnail-logo-name">{logoPath}</span> : null}
        </div>
        <button type="button" className="primary" data-testid="highlight-thumbnail-generate" disabled={busy !== ""} onClick={generateThumbnails}>
          {busy === "thumbnails" ? "Generating…" : "Generate thumbnails"}
        </button>
        {optionA || optionB ? (
          <div className="highlight-thumbnail-options" data-testid="highlight-thumbnail-options">
            {optionA ? (
              <ThumbnailOption runId={runId} option="option-a" name="option-a.jpg" chosen={review.chosenThumbnail === "option-a"} busy={busy !== ""} onChoose={() => chooseThumbnail("option-a")} />
            ) : null}
            {optionB ? (
              <ThumbnailOption runId={runId} option="option-b" name="option-b.jpg" chosen={review.chosenThumbnail === "option-b"} busy={busy !== ""} onChoose={() => chooseThumbnail("option-b")} />
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function HighlightsView({
  highlights,
  onSaveHighlights,
}: {
  highlights: HighlightsSettings;
  onSaveHighlights: (next: HighlightsSettings) => Promise<void>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [sources, setSources] = useState<HighlightsSourceListing | null>(null);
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
  const [discardRunId, setDiscardRunId] = useState<string | null>(null);
  const [autoOfferOpen, setAutoOfferOpen] = useState(() => !highlights.autoPrepare && !highlights.autoPrepareOfferSeen);
  const [reelOfferOpen, setReelOfferOpen] = useState(false);
  const [saveNote, setSaveNote] = useState("");
  const folderInput = useRef<HTMLInputElement | null>(null);
  const selectedRunRef = useRef<string | null>(null);
  const selectionSeq = useRef(0);
  const pendingStart = useRef<{ sourcePath: string; at: number } | null>(null);
  const autoOfferSeenSaved = useRef(false);
  const reelOfferHandled = useRef(false);

  // Each offer is shown at most once ever. Mark it seen as soon as it is
  // displayed; the local open flag keeps it on screen for this visit even
  // though the saved settings now say it has been seen.
  useEffect(() => {
    if (!autoOfferOpen || autoOfferSeenSaved.current || highlights.autoPrepareOfferSeen) return;
    autoOfferSeenSaved.current = true;
    void onSaveHighlights({ ...highlights, autoPrepareOfferSeen: true }).catch((err: unknown) => {
      setError(plainIpcError(err, "The offer could not be saved."));
    });
  }, [autoOfferOpen, highlights, onSaveHighlights]);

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
        const pending = pendingStart.current;
        if (pending) {
          const started = rows.find((run) => run.sourcePath === pending.sourcePath && run.createdAt >= pending.at - 2_000);
          if (started) {
            pendingStart.current = null;
            setChosenRunId(started.runId);
            setStarting(false);
          }
        }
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

  const loadShortlist = useCallback((runId: string) => {
    const bridge = api();
    if (!bridge) return;
    setCandidatesError("");
    setCandidatesErrorRunId(null);
    setCandidates(null);
    setSelection(null);
    setSelectionRunId(runId);
    void Promise.all([bridge.highlightsCandidates(runId), bridge.highlightsSelection(runId)]).then(([view, saved]) => {
      if (selectedRunRef.current !== runId) return;
      setCandidates(view);
      setSelection(saved);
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
    void onSaveHighlights({ ...highlights, reelBuildOfferSeen: true }).catch((err: unknown) => {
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
    setSaveNote("Saving…");
    try {
      await onSaveHighlights({ ...highlights, sourceFolder: trimmed });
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

  function enableFromOffer(which: "auto" | "reel"): void {
    if (which === "auto") setAutoOfferOpen(false);
    else setReelOfferOpen(false);
    const seen = which === "auto" ? { autoPrepareOfferSeen: true } : { reelBuildOfferSeen: true };
    void onSaveHighlights({ ...highlights, autoPrepare: true, ...seen }).catch((err: unknown) => {
      setError(plainIpcError(err, "Auto-prepare could not be enabled."));
    });
  }

  function dismissOffer(which: "auto" | "reel"): void {
    if (which === "auto") setAutoOfferOpen(false);
    else setReelOfferOpen(false);
    const seen = which === "auto" ? { autoPrepareOfferSeen: true } : { reelBuildOfferSeen: true };
    void onSaveHighlights({ ...highlights, ...seen }).catch((err: unknown) => {
      setError(plainIpcError(err, "The offer could not be dismissed."));
    });
  }

  function startRun(): void {
    const bridge = api();
    if (!bridge || !selectedSource) return;
    setStarting(true);
    setError("");
    pendingStart.current = { sourcePath: selectedSource, at: Date.now() };
    // The start call resolves when the run finishes; the list poll shows the
    // new run while it is still going, so the page never waits on this call.
    void bridge.highlightsStartRun(selectedSource).then((run) => {
      pendingStart.current = null;
      setStarting(false);
      setSelectedRunId(run.runId);
    }).catch((err: unknown) => {
      pendingStart.current = null;
      setStarting(false);
      setError(plainIpcError(err, "The analysis could not be started."));
    });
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
  const visibleCandidates = activeCandidates?.candidates.filter((candidate) => !rejected.includes(`${candidate.startSec}-${candidate.endSec}`)) ?? [];

  function pickCandidate(candidate: HighlightsCandidateView): void {
    if (!selectedRunId) return;
    savePicks(selectedRunId, toggleCandidate(candidate, picks, durationSec));
  }

  function rejectCandidate(candidate: HighlightsCandidateView): void {
    if (!selectedRunId) return;
    const runId = selectedRunId;
    setRejectedByRun((current) => ({ ...current, [runId]: [...(current[runId] ?? []), `${candidate.startSec}-${candidate.endSec}`] }));
    const at = pickIndexForCandidate(candidate, picks);
    if (at >= 0) savePicks(runId, picks.filter((_, index) => index !== at));
  }

  function movePick(index: number, direction: -1 | 1): void {
    if (!selectedRunId) return;
    savePicks(selectedRunId, reorderPick(picks, index, direction));
  }

  function nudge(index: number, edge: "start" | "end", deltaSec: number): void {
    if (!selectedRunId) return;
    savePicks(selectedRunId, picks.map((pick, at) => (at === index ? nudgePick(pick, edge, deltaSec, durationSec) : pick)));
  }

  return (
    <section className="panel highlights-page" data-testid="highlights">
      <header className="highlights-head">
        <h2>Highlights</h2>
        <p className="form-note">Point Highlights at a recording. It transcribes it, scans the audio, and offers the moments worth cutting. No model or API key is involved.</p>
      </header>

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

      <div className="highlight-settings" data-testid="highlights-settings">
        <label>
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
        <label>
          Whisper model
          <select
            data-testid="highlights-model"
            value={highlights.whisperModel}
            onChange={(event) => {
              const next = event.target.value === "base" ? "base" : "small";
              void onSaveHighlights({ ...highlights, whisperModel: next }).catch((err: unknown) => {
                setError(plainIpcError(err, "The model could not be saved."));
              });
            }}
          >
            <option value="small">Small (better accuracy)</option>
            <option value="base">Base (faster)</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            data-testid="highlights-auto-prepare"
            checked={highlights.autoPrepare}
            onChange={(event) => {
              const next = event.currentTarget.checked;
              void onSaveHighlights({ ...highlights, autoPrepare: next }).catch((err: unknown) => {
                setError(plainIpcError(err, "The auto-prepare setting could not be saved."));
              });
            }}
          />
          Prepare highlights automatically when a recording stops
        </label>
        {saveNote ? <span className="count" data-testid="highlights-save-note">{saveNote}</span> : null}
      </div>

      <section className="highlight-sources" data-testid="highlights-sources">
        <header className="highlight-section-head">
          <h3>Recordings</h3>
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
            <ul className="highlight-source-list">
              {sources.files.map((file) => (
                <li key={file.path}>
                  <SourceRow file={file} selected={selectedSource === file.path} onSelect={() => setSelectedSource(file.path)} />
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="primary"
              data-testid="highlights-start"
              disabled={!selectedSource || starting}
              onClick={startRun}
            >
              {starting ? "Starting…" : "Analyze recording"}
            </button>
            {!selectedSource ? <p className="form-note">Choose a recording above.</p> : null}
          </>
        )}
      </section>

      <section className="highlight-runs" data-testid="highlights-runs">
        <header className="highlight-section-head">
          <h3>Runs</h3>
        </header>
        {listError ? <p className="form-note" data-testid="highlights-list-error">{listError}</p> : null}
        {runs === null ? (
          <p className="count">Loading runs…</p>
        ) : runs.length === 0 ? (
          <p className="form-note" data-testid="highlights-no-runs">No analyses yet. Pick a recording above and start one.</p>
        ) : (
          <ul className="highlight-run-list">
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
              />
            ))}
          </ul>
        )}
      </section>

      <section className="highlight-shortlist" data-testid="highlights-shortlist">
        <header className="highlight-section-head">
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
            This run failed at {HIGHLIGHT_STEP_LABELS[selectedRun.report?.failedStep ?? selectedRun.step].toLowerCase()}: {selectedRun.report?.reason || "the step did not finish."} Retry is on the run above.
          </p>
        ) : selectedRun.status === "interrupted" || selectedRun.status === "cancelled" ? (
          <p className="form-note" data-testid="highlights-stopped-note">
            {selectedRun.status === "cancelled" ? "This run was cancelled." : "This run was interrupted before it finished."} {selectedRun.report?.reason || ""}
            {selectedRun.status === "interrupted" ? " Retry is on the run above." : ""}
          </p>
        ) : activeCandidatesError ? (
          <div className="banner" role="status" data-testid="highlights-candidates-error">
            <p>{activeCandidatesError}</p>
            <button type="button" className="ghost" onClick={() => selectedRunId && loadShortlist(selectedRunId)}>Try again</button>
          </div>
        ) : activeCandidates === null ? (
          <p className="count">Loading the shortlist…</p>
        ) : activeCandidates.candidates.length === 0 ? (
          <div className="highlight-quiet" data-testid="highlights-quiet">
            <strong>This stream was quiet.</strong>
            <p className="form-note">No moments stood out enough to cut. That is a result, not an error — pick another recording or choose a different model and run it again.</p>
          </div>
        ) : (
          <>
            {picks.length > 0 ? (
              <div className="highlight-picks" data-testid="highlight-picks">
                <header className="highlight-section-head">
                  <h4>Picks · {picks.length}</h4>
                  <span className="form-note">Saved to this run for rendering.</span>
                </header>
                <ol>
                  {picks.map((pick, index) => (
                    <li key={`${index}-${pick.startSec}`} data-testid={`highlight-pick-${index}`}>
                      <span className="highlight-pick-range">{index + 1}. {formatCandidateRange(pick.startSec, pick.endSec)}</span>
                      <span className="highlight-pick-controls">
                        <button type="button" className="ghost" data-testid={`highlight-pick-up-${index}`} disabled={index === 0} onClick={() => movePick(index, -1)}>Up</button>
                        <button type="button" className="ghost" data-testid={`highlight-pick-down-${index}`} disabled={index === picks.length - 1} onClick={() => movePick(index, 1)}>Down</button>
                        <button type="button" className="ghost" data-testid={`highlight-pick-in-earlier-${index}`} onClick={() => nudge(index, "start", -5)}>In −5s</button>
                        <button type="button" className="ghost" data-testid={`highlight-pick-in-later-${index}`} onClick={() => nudge(index, "start", 5)}>In +5s</button>
                        <button type="button" className="ghost" data-testid={`highlight-pick-out-earlier-${index}`} onClick={() => nudge(index, "end", -5)}>Out −5s</button>
                        <button type="button" className="ghost" data-testid={`highlight-pick-out-later-${index}`} onClick={() => nudge(index, "end", 5)}>Out +5s</button>
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            ) : (
              <p className="form-note" data-testid="highlights-no-picks">No picks yet. Pick the moments worth cutting below.</p>
            )}
            <div className="highlight-candidate-list">
              {visibleCandidates.map((candidate) => (
                <HighlightCandidateCard
                  key={`${candidate.startSec}-${candidate.endSec}`}
                  candidate={candidate}
                  picked={pickIndexForCandidate(candidate, picks) >= 0}
                  onPick={() => pickCandidate(candidate)}
                  onReject={() => rejectCandidate(candidate)}
                />
              ))}
            </div>
            {visibleCandidates.length === 0 ? (
              <div className="highlight-quiet" data-testid="highlights-all-rejected">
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
            <p className="form-note">Clip length stays between 10 and 90 seconds. Picks save as you change them.</p>
          </>
        )}
      </section>

      {selectedRunId && picks.length > 0 ? <HighlightReviewSection runId={selectedRunId} onRendered={noteReelRendered} /> : null}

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
    </section>
  );
}
