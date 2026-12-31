/**
 * Settings → Highlights: the thumbnail-style designer (#913 PR 2, #965).
 *
 * The section reuses one editor twice: once for the Reel thumbnail profile and
 * once for the VOD thumbnail profile. Each editor edits a draft of
 * `ThumbnailStyleProfile` and saves it through the normal
 * `app:update-settings` path on its own key (`reelThumbnailStyle` /
 * `vodThumbnailStyle`; null means the app's built-in thumbnails for that
 * output type). The two drafts and saves are independent.
 *
 * The preview renders that draft over a real frame from one of the user's own
 * finished highlights runs — never a placeholder image.
 *
 * The save rule is deliberately small: when a preview frame exists, Save stays
 * disabled until the current session has rendered at least one preview, and it
 * is held again while the preview for the current draft is still rendering or
 * has just failed. With no finished run at all (a fresh install) Save is
 * allowed and the style applies from the next run. A frame-lookup failure is
 * not a fresh install: it keeps Save locked and says so.
 */

import { useEffect, useRef, useState } from "react";
import type { HighlightsCandidatesView } from "../../../shared/highlights-candidates";
import { formatClock } from "../../../shared/highlights-candidates";
import { plainIpcError } from "../../../shared/ipc-error";
import {
  ANCHOR_POSITIONS,
  BUNDLED_THUMBNAIL_FONTS,
  LINE_POSITIONS,
  LOGO_ANCHOR_SPACES,
  PANEL_SIDES,
  SIZE_MODES,
  THUMBNAIL_CORNERS,
  defaultThumbnailStyleProfile,
  sanitizeThumbnailStyleProfile,
  thumbnailStylePresets,
  type AnchorPosition,
  type LinePosition,
  type LogoAnchor,
  type PanelSide,
  type SizeMode,
  type ThumbnailCorner,
  type ThumbnailFormat,
  type ThumbnailStyleProfile,
} from "../../../shared/thumbnail-style";
import { api } from "../../api";
import { CheckRow } from "../CheckRow";
import { ColorField } from "../ColorField";
import { SliderField } from "../SliderField";
import { UnsavedChangesBar } from "../UnsavedChangesBar";
import { useUnsavedLeave } from "../useUnsavedLeave";
import { SettingsSection } from "./fields";
import { useSettingsView } from "./settings-context";

interface PreviewFrame {
  runId: string;
  frameFile: string;
  dataUrl: string;
  label: string;
}

interface FrameLookup {
  frames: PreviewFrame[];
  /** Runs exist (or the run list failed), but no frame could be loaded. */
  failed: boolean;
}

const DEFAULT_LINES = { title: "Title line", subtitle: "Subtitle line" };
const PREVIEW_DEBOUNCE_MS = 350;

const CORNER_LABELS: Record<ThumbnailCorner, string> = {
  "top-left": "Top left",
  "top-right": "Top right",
  "bottom-left": "Bottom left",
  "bottom-right": "Bottom right",
};

const ANCHOR_LABELS: Record<AnchorPosition, string> = {
  "top-left": "Top left",
  "top-center": "Top centre",
  "top-right": "Top right",
  "middle-left": "Middle left",
  "middle-center": "Middle centre",
  "middle-right": "Middle right",
  "bottom-left": "Bottom left",
  "bottom-center": "Bottom centre",
  "bottom-right": "Bottom right",
};

const PANEL_SIDE_LABELS: Record<PanelSide, string> = {
  top: "Top band",
  right: "Right",
  bottom: "Bottom band",
  left: "Left",
};

function bytesToDataUrl(image: { mime: string; bytes: Uint8Array }): string {
  const bytes = image.bytes instanceof Uint8Array ? image.bytes : new Uint8Array(image.bytes);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return `data:${image.mime};base64,${btoa(binary)}`;
}

function cloneProfile(profile: ThumbnailStyleProfile): ThumbnailStyleProfile {
  return sanitizeThumbnailStyleProfile(profile);
}

function profileKey(profile: ThumbnailStyleProfile | null): string {
  return JSON.stringify(profile);
}

function clampInt(value: string, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * Find up to three cached candidate frames from the newest finished run that
 * has them. No finished run at all is the fresh-install case (`failed: false`);
 * runs that exist without a loadable frame, and any lookup error, are failures.
 */
async function loadPreviewFrames(): Promise<FrameLookup> {
  const bridge = api();
  if (!bridge?.highlightsListRuns || !bridge.highlightsCandidates) return { frames: [], failed: true };
  let runs;
  try {
    runs = await bridge.highlightsListRuns();
  } catch {
    return { frames: [], failed: true };
  }
  const finished = runs
    .filter((run) => run.status === "success" || run.status === "partial")
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 4);
  if (finished.length === 0) return { frames: [], failed: false };
  for (const run of finished) {
    let view: HighlightsCandidatesView;
    try {
      view = await bridge.highlightsCandidates(run.runId);
    } catch {
      continue;
    }
    const seen = new Set<string>();
    const frameFiles = view.candidates
      .filter((candidate) => candidate.thumbnail && candidate.frameFile)
      .filter((candidate) => {
        const file = candidate.frameFile as string;
        if (seen.has(file)) return false;
        seen.add(file);
        return true;
      })
      .slice(0, 3);
    if (frameFiles.length === 0) continue;
    return {
      frames: frameFiles.map((candidate) => ({
        runId: run.runId,
        frameFile: candidate.frameFile as string,
        dataUrl: bytesToDataUrl(candidate.thumbnail as { mime: string; bytes: Uint8Array }),
        label: `Frame at ${formatClock(candidate.startSec)}`,
      })),
      failed: false,
    };
  }
  return { frames: [], failed: true };
}

function ThumbnailStyleEditor({
  kind,
  saved,
  active,
}: {
  kind: ThumbnailFormat;
  saved: ThumbnailStyleProfile | null;
  /** False while this type's editor is behind the other tab; it then skips preview work. */
  active: boolean;
}) {
  const vm = useSettingsView();
  const idPrefix = `settings-thumbnail-${kind}`;
  const [draft, setDraft] = useState<ThumbnailStyleProfile | null>(() => (saved ? cloneProfile(saved) : null));
  const [format, setFormat] = useState<ThumbnailFormat>(kind);
  const [lines, setLines] = useState(DEFAULT_LINES);
  const [frames, setFrames] = useState<PreviewFrame[]>([]);
  const [framesState, setFramesState] = useState<"loading" | "ready">("loading");
  const [framesLookupFailed, setFramesLookupFailed] = useState(false);
  const [selectedFrame, setSelectedFrame] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewed, setPreviewed] = useState(false);
  // The exact draft/format/lines/frame that produced the latest successful
  // render (or the latest failure). Comparing it during render means Save is
  // held the moment an edit lands, before the debounce even fires.
  const [renderedKey, setRenderedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  // Selecting "Image" only reveals the picker button; the model keeps its
  // colour fill until a file is actually chosen, so cancelling changes nothing.
  const [panelImageArmed, setPanelImageArmed] = useState<Record<ThumbnailFormat, boolean>>({ reel: false, vod: false });
  const previewSeq = useRef(0);

  const currentFrame = framesState === "ready" && frames.length > 0
    ? frames[Math.min(selectedFrame, frames.length - 1)]
    : undefined;
  const previewKey = draft && currentFrame
    ? JSON.stringify({ profile: draft, format, lines, frameFile: currentFrame.frameFile })
    : null;

  useEffect(() => {
    let cancelled = false;
    void loadPreviewFrames().then((lookup) => {
      if (cancelled) return;
      setFrames(lookup.frames);
      setFramesLookupFailed(lookup.failed);
      setFramesState("ready");
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!active || !draft || !currentFrame || framesLookupFailed) {
      previewSeq.current += 1;
      return;
    }
    const bridge = api();
    if (!bridge?.highlightsThumbnailPreview) {
      previewSeq.current += 1;
      return;
    }
    const ticket = ++previewSeq.current;
    const timer = window.setTimeout(() => {
      if (ticket !== previewSeq.current) return;
      void bridge.highlightsThumbnailPreview(currentFrame.runId, {
        profile: draft,
        format,
        lines,
        frameFile: currentFrame.frameFile,
      }).then((image) => {
        if (ticket !== previewSeq.current) return;
        setPreviewUrl(bytesToDataUrl(image));
        setRenderedKey(previewKey);
        setFailedKey(null);
        setPreviewError(null);
        setPreviewed(true);
      }).catch((err: unknown) => {
        if (ticket !== previewSeq.current) return;
        setFailedKey(previewKey);
        setPreviewError(plainIpcError(err, "The preview could not be rendered."));
      });
    }, PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [active, currentFrame, draft, format, framesLookupFailed, lines, previewKey]);

  const dirty = profileKey(draft) !== profileKey(saved ?? null);
  const hasFrames = framesState === "ready" && frames.length > 0;
  const previewSettled = previewKey !== null && renderedKey === previewKey;
  const previewFailed = previewKey !== null && failedKey === previewKey;
  const previewPending = previewKey !== null && !previewSettled && !previewFailed;
  // No save before frame discovery finishes, and no save on a fresh draft while
  // a real frame is available until at least one preview has rendered. Every
  // later edit holds Save again until that exact draft's preview settles, so a
  // failed or stale preview cannot be saved.
  const saveLocked = draft !== null && (
    framesState !== "ready" ||
    framesLookupFailed ||
    (hasFrames && (!previewed || !previewSettled))
  );
  const saveHint = !saveLocked
    ? null
    : framesState !== "ready"
      ? "Checking for a frame from your highlights runs…"
      : framesLookupFailed
        ? "No frame could be loaded from your runs, so saving is paused."
        : previewFailed
          ? "The preview could not be rendered, so saving is paused."
          : "Waiting for the preview to render…";

  function edit(update: (next: ThumbnailStyleProfile) => void): void {
    setDraft((current) => {
      if (!current) return current;
      const next = cloneProfile(current);
      update(next);
      return next;
    });
  }

  function chooseImage(onFile: (file: string) => void): void {
    const bridge = api();
    if (!bridge?.pickMediaFile) return;
    void bridge.pickMediaFile("image").then((file) => {
      if (file) onFile(file);
    }).catch((err: unknown) => {
      vm.setError(plainIpcError(err, "That image could not be used."));
    });
  }

  function chooseFontFile(): void {
    const bridge = api();
    if (!bridge?.pickMediaFile) return;
    void bridge.pickMediaFile("font").then((file) => {
      if (file) edit((next) => {
        next.font = { kind: "file", path: file };
      });
    }).catch((err: unknown) => {
      vm.setError(plainIpcError(err, "That font file could not be used."));
    });
  }

  async function save(): Promise<void> {
    if (saveLocked) throw new Error(saveHint ?? "The preview is not ready yet.");
    await vm.onSave(kind === "reel" ? { reelThumbnailStyle: draft } : { vodThumbnailStyle: draft });
  }

  function discard(): void {
    setDraft(saved ? cloneProfile(saved) : null);
    setPreviewUrl(null);
    setPreviewError(null);
    setRenderedKey(null);
    setFailedKey(null);
    setPanelImageArmed({ reel: false, vod: false });
  }

  // The bar and the leave prompt are the repo's save-on-purpose pair; the
  // Settings form's own fields autosave separately.
  const leave = useUnsavedLeave({ dirty, onSave: save, saveDisabled: saveLocked });

  const initialSaved = saved ?? null;
  const savedKey = profileKey(initialSaved);
  const lastSavedKey = useRef(savedKey);
  // A saved profile that changed outside this section (another window, a
  // settings restore) replaces a clean draft; an edited draft stays put.
  useEffect(() => {
    const previous = lastSavedKey.current;
    lastSavedKey.current = savedKey;
    if (previous === savedKey) return;
    setDraft((current) => (profileKey(current) === previous ? (initialSaved ? cloneProfile(initialSaved) : null) : current));
  }, [initialSaved, savedKey]);

  const style = draft ? draft[format] : null;
  const previewLabel = dirty ? "Preview — unsaved" : "Preview";

  return (
    <>
      <div className="thumbnail-designer" data-testid={`thumbnail-designer-${kind}`} data-thumbnail-kind={kind}>
        <p className="form-note">
          {kind === "reel" ? "Reel" : "VOD"} thumbnails have their own style. This editor changes only the{" "}
          {kind === "reel" ? "Reel" : "VOD"} profile; the other type keeps its own settings. Your title and subtitle
          lines still come from each run.
        </p>

        <UnsavedChangesBar
          dirty={dirty}
          suspendShortcut={leave.promptOpen}
          saveDisabled={saveLocked}
          saveHint={saveHint}
          onSave={save}
          onDiscard={discard}
        />

        <section className="thumbnail-group" data-testid="thumbnail-enable">
          <h4>Style</h4>
          <CheckRow
            id={`${idPrefix}-enable`}
            testId="thumbnail-enable-toggle"
            checked={draft !== null}
            onChange={(on) => {
              setPreviewUrl(null);
              setPreviewError(null);
              setRenderedKey(null);
              setFailedKey(null);
              setPanelImageArmed({ reel: false, vod: false });
              setDraft(on ? (saved ? cloneProfile(saved) : defaultThumbnailStyleProfile()) : null);
            }}
          >
            Use my thumbnail style
          </CheckRow>
          <p className="count">Off uses the app&apos;s built-in thumbnails.</p>
          <div className="chips" data-testid="thumbnail-presets">
            {thumbnailStylePresets().map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="chip"
                data-testid={`thumbnail-preset-${preset.id}`}
                onClick={() => {
                  setDraft(cloneProfile(preset.profile));
                  setPanelImageArmed({ reel: false, vod: false });
                }}
              >
                {preset.name}
              </button>
            ))}
          </div>
          <p className="count">A preset starts a new draft. Nothing is saved until you save.</p>
        </section>

        <div className="thumbnail-designer-layout">
          {draft && style ? (
            <div className="thumbnail-controls">
              <section className="thumbnail-group" data-testid="thumbnail-font">
                <h4>Font</h4>
                <div className="thumbnail-font-list" data-testid="thumbnail-font-picker">
                  {BUNDLED_THUMBNAIL_FONTS.map((font) => (
                    <label key={font.id} className="check-row">
                      <input
                        type="radio"
                        name="thumbnail-font"
                        data-testid={`thumbnail-font-${font.id}`}
                        checked={draft.font.kind === "bundled" && draft.font.id === font.id}
                        onChange={() => edit((next) => {
                          next.font = { kind: "bundled", id: font.id };
                        })}
                      />
                      <span>{font.label}</span>
                    </label>
                  ))}
                </div>
                <button type="button" className="ghost" data-testid="thumbnail-font-file" onClick={chooseFontFile}>
                  Use my own font file…
                </button>
                {draft.font.kind === "file" ? (
                  <p className="count" data-testid="thumbnail-font-file-path">{draft.font.path}</p>
                ) : null}
              </section>

              <section className="thumbnail-group" data-testid="thumbnail-text-treatment">
                <h4>Text treatment</h4>
                <ColorField label="Fill colour" value={draft.text.fill} onChange={(value) => edit((next) => {
                  next.text.fill = value;
                })} />
                <CheckRow
                  id={`${idPrefix}-accent`}
                  testId="thumbnail-accent-toggle"
                  checked={draft.text.accent !== null}
                  onChange={(on) => edit((next) => {
                    next.text.accent = on ? next.text.accent ?? "#ffd166" : null;
                  })}
                >
                  Use an accent colour for the subtitle
                </CheckRow>
                {draft.text.accent !== null ? (
                  <ColorField label="Accent colour" value={draft.text.accent} onChange={(value) => edit((next) => {
                    next.text.accent = value;
                  })} />
                ) : null}
                <ColorField
                  label="Outline colour"
                  value={draft.text.outline}
                  disabled={draft.text.outlineWidth === 0}
                  onChange={(value) => edit((next) => {
                    next.text.outline = value;
                  })}
                />
                <SliderField
                  label="Outline width"
                  value={String(draft.text.outlineWidth)}
                  min={0}
                  max={20}
                  suffix=" px"
                  testId="thumbnail-outline-width"
                  onDraft={(value) => edit((next) => {
                    next.text.outlineWidth = clampInt(value, 0, 20, next.text.outlineWidth);
                  })}
                />
                <CheckRow
                  id={`${idPrefix}-shadow`}
                  testId="thumbnail-shadow"
                  checked={draft.text.shadow}
                  onChange={(on) => edit((next) => {
                    next.text.shadow = on;
                  })}
                >
                  Drop shadow
                </CheckRow>
              </section>

              <section className="thumbnail-group" data-testid="thumbnail-lines">
                <h4>Title / subtitle lines — {format === "reel" ? "Reel" : "VOD"}</h4>
                {(["title", "subtitle"] as const).map((role) => {
                  const line = style.lines[role];
                  const name = role === "title" ? "title" : "subtitle";
                  return (
                    <div key={role} className="thumbnail-line" data-testid={`thumbnail-line-${role}`}>
                      <strong>{role === "title" ? "Title line" : "Subtitle line"}</strong>
                      <CheckRow
                        id={`${idPrefix}-${role}-show`}
                        testId={`thumbnail-${role}-show`}
                        checked={line.show}
                        onChange={(on) => edit((next) => {
                          next[format].lines[role].show = on;
                        })}
                      >
                        Show this line
                      </CheckRow>
                      <label className="stacked-field">
                        Position
                        <select
                          data-testid={`thumbnail-${role}-position`}
                          value={line.position}
                          disabled={!line.show}
                          onChange={(event) => edit((next) => {
                            next[format].lines[role].position = event.target.value as LinePosition;
                          })}
                        >
                          {LINE_POSITIONS.map((position) => (
                            <option
                              key={position}
                              value={position}
                              disabled={position === "panel" && !style.panel.enabled}
                              title={position === "panel" && !style.panel.enabled ? "The panel is off, so this line uses the bottom-left stack." : undefined}
                            >
                              {position === "bottom-left" ? "Bottom-left stack" : position === "panel" ? "In the panel" : "Top"}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="stacked-field">
                        Size behaviour
                        <select
                          data-testid={`thumbnail-${role}-size-mode`}
                          value={line.sizeMode}
                          disabled={!line.show}
                          onChange={(event) => edit((next) => {
                            next[format].lines[role].sizeMode = event.target.value as SizeMode;
                          })}
                        >
                          {SIZE_MODES.map((mode) => (
                            <option key={mode} value={mode}>
                              {mode === "fixed" ? "Fixed" : "Shrink to fit"}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="stacked-field">
                        Size (pixels)
                        <input
                          type="number"
                          min={8}
                          max={200}
                          data-testid={`thumbnail-${role}-size`}
                          value={String(line.size)}
                          disabled={!line.show}
                          onChange={(event) => edit((next) => {
                            next[format].lines[role].size = clampInt(event.target.value, 8, 200, next[format].lines[role].size);
                          })}
                        />
                      </label>
                      <div className="thumbnail-offset-row">
                        <label className="stacked-field">
                          Nudge across (pixels)
                          <input
                            type="number"
                            min={-1000}
                            max={1000}
                            data-testid={`thumbnail-${role}-offset-x`}
                            value={String(line.offsetX)}
                            disabled={!line.show}
                            onChange={(event) => edit((next) => {
                              next[format].lines[role].offsetX = clampInt(event.target.value, -1000, 1000, next[format].lines[role].offsetX);
                            })}
                          />
                        </label>
                        <label className="stacked-field">
                          Nudge down (pixels)
                          <input
                            type="number"
                            min={-1000}
                            max={1000}
                            data-testid={`thumbnail-${role}-offset-y`}
                            value={String(line.offsetY)}
                            disabled={!line.show}
                            onChange={(event) => edit((next) => {
                              next[format].lines[role].offsetY = clampInt(event.target.value, -1000, 1000, next[format].lines[role].offsetY);
                            })}
                          />
                        </label>
                      </div>
                      <label className="stacked-field">
                        Sample text (preview only)
                        <input
                          data-testid={`thumbnail-sample-${name}`}
                          value={lines[role === "title" ? "title" : "subtitle"]}
                          disabled={!line.show}
                          onChange={(event) => setLines((current) => ({
                            ...current,
                            [role === "title" ? "title" : "subtitle"]: event.target.value,
                          }))}
                        />
                      </label>
                    </div>
                  );
                })}
              </section>

              <section className="thumbnail-group" data-testid="thumbnail-logo">
                <h4>Logo / watermark</h4>
                <button
                  type="button"
                  className="ghost"
                  data-testid="thumbnail-logo-file"
                  onClick={() => chooseImage((file) => edit((next) => {
                    next.logo.path = file;
                  }))}
                >
                  Choose logo…
                </button>
                {draft.logo.path ? (
                  <>
                    <p className="count" data-testid="thumbnail-logo-path">{draft.logo.path}</p>
                    <button
                      type="button"
                      className="ghost"
                      data-testid="thumbnail-logo-remove"
                      onClick={() => edit((next) => {
                        next.logo.path = null;
                        next.logo.alwaysShow = false;
                      })}
                    >
                      Remove logo
                    </button>
                  </>
                ) : null}
                <CheckRow
                  id={`${idPrefix}-logo-always`}
                  testId="thumbnail-logo-always"
                  checked={draft.logo.alwaysShow}
                  onChange={(on) => edit((next) => {
                    next.logo.alwaysShow = on;
                  })}
                >
                  Draw this logo on every thumbnail
                </CheckRow>
                <p className="count">Off leaves the logo out.</p>
                <label className="stacked-field">
                  Corner
                  <select
                    data-testid="thumbnail-logo-corner"
                    value={draft.logo.corner}
                    disabled={!draft.logo.path}
                    onChange={(event) => edit((next) => {
                      next.logo.corner = event.target.value as ThumbnailCorner;
                    })}
                  >
                    {THUMBNAIL_CORNERS.map((corner) => (
                      <option key={corner} value={corner}>{CORNER_LABELS[corner]}</option>
                    ))}
                  </select>
                </label>
                <label className="stacked-field">
                  Corner on {format === "reel" ? "reels" : "VOD thumbnails"}
                  <select
                    data-testid="thumbnail-format-logo-corner"
                    value={style.logoCorner ?? "shared"}
                    disabled={!draft.logo.path}
                    onChange={(event) => edit((next) => {
                      next[format].logoCorner = event.target.value === "shared" ? null : event.target.value as ThumbnailCorner;
                    })}
                  >
                    <option value="shared">Use the shared corner</option>
                    {THUMBNAIL_CORNERS.map((corner) => (
                      <option key={corner} value={corner}>{CORNER_LABELS[corner]}</option>
                    ))}
                  </select>
                </label>
                <label className="stacked-field">
                  Exact placement
                  <select
                    data-testid="thumbnail-logo-anchor"
                    value={draft.logo.anchor ?? "corner"}
                    disabled={!draft.logo.path}
                    onChange={(event) => edit((next) => {
                      next.logo.anchor = event.target.value === "corner" ? null : event.target.value as LogoAnchor;
                    })}
                  >
                    <option value="corner">Corner (use the corner above)</option>
                    {LOGO_ANCHOR_SPACES.map((space) => (
                      <optgroup key={space} label={space === "panel" ? "In the panel" : "On the canvas"}>
                        {ANCHOR_POSITIONS.map((position) => (
                          <option key={`${space}-${position}`} value={`${space}-${position}`}>
                            {ANCHOR_LABELS[position]}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
                <p className="count">A panel anchor uses that panel when the panel is on; otherwise it uses the canvas.</p>
                <div className="thumbnail-offset-row">
                  <label className="stacked-field">
                    Nudge across (pixels)
                    <input
                      type="number"
                      min={-1000}
                      max={1000}
                      data-testid="thumbnail-logo-offset-x"
                      value={String(draft.logo.offsetX)}
                      disabled={!draft.logo.path}
                      onChange={(event) => edit((next) => {
                        next.logo.offsetX = clampInt(event.target.value, -1000, 1000, next.logo.offsetX);
                      })}
                    />
                  </label>
                  <label className="stacked-field">
                    Nudge down (pixels)
                    <input
                      type="number"
                      min={-1000}
                      max={1000}
                      data-testid="thumbnail-logo-offset-y"
                      value={String(draft.logo.offsetY)}
                      disabled={!draft.logo.path}
                      onChange={(event) => edit((next) => {
                        next.logo.offsetY = clampInt(event.target.value, -1000, 1000, next.logo.offsetY);
                      })}
                    />
                  </label>
                </div>
                <SliderField
                  label="Size"
                  value={String(draft.logo.sizePercent)}
                  min={1}
                  max={100}
                  suffix="%"
                  testId="thumbnail-logo-size"
                  disabled={!draft.logo.path}
                  onDraft={(value) => edit((next) => {
                    next.logo.sizePercent = clampInt(value, 1, 100, next.logo.sizePercent);
                  })}
                />
                <SliderField
                  label="Opacity"
                  value={String(draft.logo.opacity)}
                  min={0}
                  max={100}
                  suffix="%"
                  testId="thumbnail-logo-opacity"
                  disabled={!draft.logo.path}
                  onDraft={(value) => edit((next) => {
                    next.logo.opacity = clampInt(value, 0, 100, next.logo.opacity);
                  })}
                />
                <label className="stacked-field">
                  Inset from the corner (pixels)
                  <input
                    type="number"
                    min={0}
                    max={400}
                    data-testid="thumbnail-logo-inset"
                    value={String(draft.logo.inset)}
                    disabled={!draft.logo.path}
                    onChange={(event) => edit((next) => {
                      next.logo.inset = clampInt(event.target.value, 0, 400, next.logo.inset);
                    })}
                  />
                </label>
              </section>

              <section className="thumbnail-group" data-testid="thumbnail-format-panel">
                <h4>{format === "reel" ? "Reel" : "VOD"} panel</h4>
                <CheckRow
                  id={`${idPrefix}-panel-enabled`}
                  testId="thumbnail-panel-enabled"
                  checked={style.panel.enabled}
                  onChange={(on) => edit((next) => {
                    next[format].panel.enabled = on;
                  })}
                >
                  Show a panel
                </CheckRow>
                <label className="stacked-field">
                  Side
                  <select
                    data-testid="thumbnail-panel-side"
                    value={style.panel.side}
                    disabled={!style.panel.enabled}
                    onChange={(event) => edit((next) => {
                      next[format].panel.side = event.target.value as PanelSide;
                    })}
                  >
                    {PANEL_SIDES.map((side) => (
                      <option key={side} value={side}>{PANEL_SIDE_LABELS[side]}</option>
                    ))}
                  </select>
                </label>
                <label className="stacked-field">
                  Fill
                  <select
                    data-testid="thumbnail-panel-fill-kind"
                    value={panelImageArmed[format] ? "image" : style.panel.fill.kind}
                    disabled={!style.panel.enabled}
                    onChange={(event) => {
                      if (event.target.value === "image") {
                        // Reveal the button; the picker opens only when it is clicked.
                        setPanelImageArmed((current) => ({ ...current, [format]: true }));
                        return;
                      }
                      setPanelImageArmed((current) => ({ ...current, [format]: false }));
                      edit((next) => {
                        next[format].panel.fill = {
                          kind: "color",
                          color: next[format].panel.fill.kind === "color" ? next[format].panel.fill.color : "#0b1220",
                        };
                      });
                    }}
                  >
                    <option value="color">Solid colour</option>
                    <option value="image">Image</option>
                  </select>
                </label>
                {style.panel.fill.kind === "image" ? (
                  <>
                    <p className="count" data-testid="thumbnail-panel-image-path">{style.panel.fill.path}</p>
                    <button
                      type="button"
                      className="ghost"
                      data-testid="thumbnail-panel-image"
                      disabled={!style.panel.enabled}
                      onClick={() => chooseImage((file) => {
                        setPanelImageArmed((current) => ({ ...current, [format]: false }));
                        edit((next) => {
                          next[format].panel.fill = { kind: "image", path: file };
                        });
                      })}
                    >
                      Choose panel image…
                    </button>
                  </>
                ) : panelImageArmed[format] ? (
                  <>
                    <p className="count" data-testid="thumbnail-panel-image-pending">No image chosen yet.</p>
                    <button
                      type="button"
                      className="ghost"
                      data-testid="thumbnail-panel-image"
                      disabled={!style.panel.enabled}
                      onClick={() => chooseImage((file) => {
                        setPanelImageArmed((current) => ({ ...current, [format]: false }));
                        edit((next) => {
                          next[format].panel.fill = { kind: "image", path: file };
                        });
                      })}
                    >
                      Choose panel image…
                    </button>
                  </>
                ) : (
                  <ColorField
                    label="Panel colour"
                    value={style.panel.fill.color}
                    disabled={!style.panel.enabled}
                    onChange={(value) => edit((next) => {
                      next[format].panel.fill = { kind: "color", color: value };
                    })}
                  />
                )}
                <CheckRow
                  id={`${idPrefix}-divider`}
                  testId="thumbnail-divider"
                  checked={style.panel.divider.enabled}
                  disabled={!style.panel.enabled}
                  onChange={(on) => edit((next) => {
                    next[format].panel.divider.enabled = on;
                  })}
                >
                  Show a divider line
                </CheckRow>
                {style.panel.divider.enabled ? (
                  <ColorField
                    label="Divider colour"
                    value={style.panel.divider.color}
                    disabled={!style.panel.enabled}
                    onChange={(value) => edit((next) => {
                      next[format].panel.divider.color = value;
                    })}
                  />
                ) : null}
              </section>
            </div>
          ) : (
            <div className="thumbnail-controls">
              <p className="form-note" data-testid="thumbnail-style-off">
                Turn on “Use my thumbnail style” to choose a font, lines, and a panel.
              </p>
            </div>
          )}

          <aside className="thumbnail-preview" data-testid="thumbnail-preview">
              <div className="thumbnail-format-row">
                <span className="count" data-testid="thumbnail-format-label">Editing:</span>
                <div className="chips" data-testid="thumbnail-format-switch">
                  {(["reel", "vod"] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="chip"
                      data-testid={`thumbnail-format-${value}`}
                      aria-pressed={format === value}
                      onClick={() => setFormat(value)}
                    >
                      {value === "reel" ? "Reel" : "VOD"}
                    </button>
                  ))}
                </div>
              </div>
              {framesState === "loading" ? (
                <p className="form-note" data-testid="thumbnail-preview-loading">Looking for a frame from your highlights runs…</p>
              ) : framesLookupFailed ? (
                <div data-testid="thumbnail-preview-lookup-failed">
                  <p className="form-error" data-testid="thumbnail-preview-error">
                    No frame could be loaded from your runs. Saving stays paused until a preview can render.
                  </p>
                </div>
              ) : frames.length === 0 ? (
                <div data-testid="thumbnail-preview-empty">
                  <p className="form-note">Run highlights on a stream first — the preview needs a real frame from one of your streams.</p>
                  <p className="count">
                    {draft
                      ? "This style will apply from your next highlights run."
                      : "Turn on a style to use it on your next highlights run."}
                  </p>
                </div>
              ) : draft === null ? (
                <p className="form-note" data-testid="thumbnail-preview-off">
                  Turn on “Use my thumbnail style” to preview it on your own frame.
                </p>
              ) : (
                <>
                  <p className="count" data-testid="thumbnail-preview-label">{previewLabel}</p>
                  {previewUrl ? (
                    <img data-testid="thumbnail-preview-image" src={previewUrl} alt={`Thumbnail preview for the ${format === "reel" ? "reel" : "VOD"}`} />
                  ) : (
                    <div className="thumbnail-preview-placeholder" data-testid="thumbnail-preview-busy">
                      {previewPending ? "Rendering preview…" : "The preview will appear here."}
                    </div>
                  )}
                  {previewPending && previewUrl ? (
                    <p className="count" data-testid="thumbnail-preview-rendering">Rendering preview…</p>
                  ) : null}
                  {previewFailed && previewError ? <p className="form-error" data-testid="thumbnail-preview-error">{previewError}</p> : null}
                  <div className="thumbnail-frames" data-testid="thumbnail-frames">
                    {frames.map((frame, index) => (
                      <button
                        key={frame.frameFile}
                        type="button"
                        className="thumbnail-frame"
                        data-testid={`thumbnail-frame-${index}`}
                        aria-pressed={index === selectedFrame}
                        title={frame.label}
                        onClick={() => setSelectedFrame(index)}
                      >
                        <img src={frame.dataUrl} alt={frame.label} />
                      </button>
                    ))}
                  </div>
                  <p className="count">Frames come from your own highlights runs.</p>
                </>
              )}
          </aside>
        </div>
      </div>
      {leave.dialog}
    </>
  );
}

/**
 * Settings → Highlights (#965). One clearly labeled switch chooses which
 * output type's profile the reused editor is editing; both editors stay
 * mounted so a draft survives a trip to the other type. Each saves only its
 * own settings key.
 */
export function HighlightsSection() {
  const vm = useSettingsView();
  const [kind, setKind] = useState<ThumbnailFormat>("reel");
  const savedReel = vm.settings.reelThumbnailStyle;
  const savedVod = vm.settings.vodThumbnailStyle;

  return (
    <SettingsSection id="highlights">
      <div className="thumbnail-designer" id="settings-thumbnail-style" data-testid="thumbnail-designer" tabIndex={-1}>
        <div className="thumbnail-format-row" data-testid="thumbnail-profile-switch">
          <span className="count">Editing:</span>
          <div className="chips">
            {(["reel", "vod"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className="chip"
                data-testid={`thumbnail-profile-${value}`}
                aria-pressed={kind === value}
                onClick={() => setKind(value)}
              >
                {value === "reel" ? "Reel thumbnail style" : "VOD thumbnail style"}
              </button>
            ))}
          </div>
        </div>
        <div data-testid="thumbnail-profile-section-reel" hidden={kind !== "reel"}>
          <ThumbnailStyleEditor kind="reel" saved={savedReel} active={kind === "reel"} />
        </div>
        <div data-testid="thumbnail-profile-section-vod" hidden={kind !== "vod"}>
          <ThumbnailStyleEditor kind="vod" saved={savedVod} active={kind === "vod"} />
        </div>
      </div>
    </SettingsSection>
  );
}
