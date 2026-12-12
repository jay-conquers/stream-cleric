import { useEffect, useRef, useState } from "react";
import { ACTION_KIND_LABELS, ACTION_KINDS } from "../../shared/actions-form";
import { insertLivePlaceholder, LIVE_INSERT_GROUPS, previewLiveLine } from "../../shared/live-feed";
import type { LiveValueKey } from "../../shared/live-snapshot";
import type { ResolvedWidget } from "../../shared/overlay-layout";
import { isLibraryWidget } from "../../shared/overlay-widgets";
import type { BuiltinTtsSettings } from "../../shared/tts-builtin";
import type { TtsPanel } from "../../shared/tts";
import { FontPicker, useFontChoices, type FontChoice } from "./FontPicker";
import { PollGraphStyleEditor } from "./PollGraphStyle";
import { ShoutoutPlacement } from "./ShoutoutPlacement";
import { SpeechCardHost, SpeechCardSettings } from "./SpeechCardSettings";

const TEXT_WIDGETS = new Set([
  "builtin.label",
  "builtin.goal",
  "builtin.event-list",
  "builtin.timer",
  "builtin.now-playing",
  "builtin.alerts",
]);

const GOAL_KINDS = [
  ["follow", "Follow"],
  ["sub", "Subscription"],
  ["cheer", "Cheer"],
  ["tip", "Tip"],
  ["custom", "Custom"],
] as const;

const TIMER_MODES = [
  ["countdown", "Countdown"],
  ["countup", "Count up"],
  ["uptime", "Uptime"],
] as const;

export function OverlayWidgetSettings({
  widget,
  liveValues,
  onSettings,
  onGoalReset,
  onTimer,
  onPickMedia,
  fonts,
  speech,
  onSpeech,
  onOpenAlerts,
}: {
  widget: ResolvedWidget;
  liveValues?: Partial<Record<LiveValueKey, string>>;
  onSettings: (patch: Record<string, unknown>) => Promise<void>;
  onGoalReset: () => Promise<void>;
  onTimer: (command: "start" | "pause" | "reset") => Promise<void>;
  onPickMedia: (kind: "image" | "video") => Promise<string | null>;
  fonts?: readonly FontChoice[];
  /** Saved speech card, when the caller already has it. Otherwise the inspector loads it. */
  speech?: BuiltinTtsSettings;
  onSpeech?: (work: () => Promise<TtsPanel>) => Promise<void>;
  onOpenAlerts?: () => void;
}) {
  const installed = useFontChoices(fonts);
  if (!isLibraryWidget(widget.type) && widget.type !== "builtin.alerts" && widget.type !== "builtin.speech") return null;
  const settings = widget.settings;
  return (
    <div className="layout-settings">
      {widget.type === "builtin.alerts" ? (
        <p className="form-note">
          Alert text and sounds are on the Alerts page.{" "}
          <button type="button" className="text-button" data-testid="alerts-edit-link" onClick={() => onOpenAlerts?.()}>
            Edit text & sounds
          </button>
        </p>
      ) : null}
      {widget.type === "builtin.speech" ? (
        speech ? (
          <SpeechCardSettings saved={speech} fonts={installed} run={onSpeech ?? (async (work) => { await work(); })} />
        ) : (
          <SpeechCardHost fonts={installed} />
        )
      ) : null}
      {widget.type === "builtin.shoutout" ? <ShoutoutPlacement /> : null}
      {widget.type === "builtin.poll" ? (
        <>
          <p className="form-note">Shows the poll graph from the Polls tab. Drag this box to place it, and drag a corner to resize it. A new Poll widget starts in the bottom-left corner. Each layout keeps its own spot, so each OBS scene can put the graph somewhere else. A saved spot stays where you left it. If this widget is not on a layout, the graph uses that same corner.</p>
          <PollGraphStyleEditor />
        </>
      ) : null}
      {widget.type === "builtin.event-list" ? (
        <fieldset className="layout-kinds">
          <legend>Events</legend>
          {ACTION_KINDS.map((kind) => (
            <label key={kind}>
              <input
                type="checkbox"
                checked={kindList(settings.kinds).includes(kind)}
                onChange={(event) => void onSettings({ kinds: nextKinds(settings.kinds, kind, event.target.checked) })}
              />
              {ACTION_KIND_LABELS[kind]}
            </label>
          ))}
          <p className="form-note">Last 25. Follows are not in chat.</p>
        </fieldset>
      ) : null}
      {widget.type === "builtin.goal" ? (
        <>
          <label>
            Counts
            <select value={text(settings.kind, "follow")} onChange={(event) => void onSettings({ kind: event.target.value })}>
              {GOAL_KINDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <TemplateField
            key={`${widget.id}-label`}
            label="Label"
            saved={text(settings.label, "")}
            max={80}
            liveValues={liveValues}
            onCommit={(label) => onSettings({ label })}
          />
          <label>
            Target
            <input
              key={`${widget.id}-target-${number(settings.target, 1)}`}
              type="number"
              min={1}
              defaultValue={number(settings.target, 1)}
              onBlur={(event) => void onSettings({ target: Number(event.target.value) })}
            />
          </label>
          <label>
            Current
            <input
              key={`${widget.id}-current-${number(settings.current, 0)}`}
              type="number"
              min={0}
              defaultValue={number(settings.current, 0)}
              onBlur={(event) => void onSettings({ current: Number(event.target.value) })}
            />
          </label>
          <button type="button" className="ghost" onClick={() => void onGoalReset()}>Reset</button>
          <label className="layout-live">
            <input
              type="checkbox"
              checked={settings.resetOnStreamStart === true}
              onChange={(event) => void onSettings({ resetOnStreamStart: event.target.checked })}
            />
            Reset when the stream starts
          </label>
          <p className="form-note">Cheers and tips add to this.</p>
        </>
      ) : null}
      {widget.type === "builtin.label" ? (
        <>
          <TemplateField
            key={`${widget.id}-text`}
            label="Text"
            saved={text(settings.text, "Label")}
            max={200}
            liveValues={liveValues}
            onCommit={(value) => onSettings({ text: value })}
          />
          <label>
            Color
            <input
              type="color"
              value={text(settings.color, "#ffffff")}
              onChange={(event) => void onSettings({ color: event.target.value })}
            />
          </label>
          <label>
            Size
            <input
              key={`${widget.id}-size-${number(settings.size, 48)}`}
              type="number"
              min={12}
              max={160}
              defaultValue={number(settings.size, 48)}
              onBlur={(event) => void onSettings({ size: Number(event.target.value) })}
            />
          </label>
          <label>
            Align
            <select value={text(settings.align, "left")} onChange={(event) => void onSettings({ align: event.target.value })}>
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
            </select>
          </label>
        </>
      ) : null}
      {widget.type === "builtin.image" ? (
        <>
          <label>
            Fit
            <select value={text(settings.fit, "contain")} onChange={(event) => void onSettings({ fit: event.target.value })}>
              <option value="contain">Contain</option>
              <option value="cover">Cover</option>
            </select>
          </label>
          <button type="button" className="ghost" onClick={() => void choose("image")}>Choose image</button>
          <p className="form-note">{settings.mediaId ? "Image ready." : "No image yet. The editor shows a dashed outline, and the live source stays empty."}</p>
        </>
      ) : null}
      {widget.type === "builtin.video" ? (
        <>
          <label className="layout-live">
            <input
              type="checkbox"
              checked={settings.loop !== false}
              onChange={(event) => void onSettings({ loop: event.target.checked })}
            />
            Loop
          </label>
          <label className="layout-live">
            <input
              type="checkbox"
              checked={settings.muted !== false}
              onChange={(event) => void onSettings({ muted: event.target.checked })}
            />
            Muted
          </label>
          <label>
            Volume
            <input
              key={`${widget.id}-volume-${number(settings.volume, 1)}`}
              type="number"
              min={0}
              max={1}
              step={0.05}
              disabled={settings.muted !== false}
              defaultValue={number(settings.volume, 1)}
              onBlur={(event) => void onSettings({ volume: Number(event.target.value) })}
            />
          </label>
          <button type="button" className="ghost" onClick={() => void choose("video")}>Choose video</button>
          <p className="form-note">Muted and looping. A third video waits.</p>
        </>
      ) : null}
      {widget.type === "builtin.timer" ? (
        <>
          <label>
            Mode
            <select value={text(settings.mode, "countdown")} onChange={(event) => void onSettings({ mode: event.target.value })}>
              {TIMER_MODES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {settings.mode === "uptime" ? (
            <p className="form-note">Starts when you go live. Resets when you stop.</p>
          ) : (
            <>
              {settings.mode === "countdown" ? (
                <label>
                  Duration (seconds)
                  <input
                    key={`${widget.id}-duration-${number(settings.durationSec, 60)}`}
                    type="number"
                    min={1}
                    max={86400}
                    defaultValue={number(settings.durationSec, 60)}
                    onBlur={(event) => void onSettings({ durationSec: Number(event.target.value) })}
                  />
                </label>
              ) : null}
              <button type="button" className="ghost" onClick={() => void onTimer("start")}>Start</button>
              <button type="button" className="ghost" onClick={() => void onTimer("pause")}>Pause</button>
              <button type="button" className="ghost" onClick={() => void onTimer("reset")}>Reset</button>
            </>
          )}
        </>
      ) : null}
      {widget.type === "builtin.now-playing" ? (
        <>
          <label>
            Timer id
            <input
              key={`${widget.id}-timer-${text(settings.timerId, "")}`}
              type="text"
              maxLength={64}
              defaultValue={text(settings.timerId, "")}
              placeholder="Any timer"
              onBlur={(event) => void onSettings({ timerId: event.target.value })}
            />
          </label>
          <p className="form-note">Shows which sound is playing. It does not start or stop it.</p>
        </>
      ) : null}
      {TEXT_WIDGETS.has(widget.type) && text(settings.missingFont, "") ? (
        <p className="form-note" data-testid="missing-font">Missing font: {text(settings.missingFont, "")}. Using the system font.</p>
      ) : null}
      {TEXT_WIDGETS.has(widget.type) ? (
        <FontPicker
          fonts={installed}
          value={text(settings.fontId, "")}
          smoothing={settings.smoothing !== false}
          onFont={(fontId) => void onSettings({ fontId })}
          onSmoothing={(smoothing) => void onSettings({ smoothing })}
        />
      ) : null}
    </div>
  );

  async function choose(kind: "image" | "video"): Promise<void> {
    const mediaId = await onPickMedia(kind);
    if (mediaId) await onSettings({ mediaId });
  }
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function number(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function kindList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && (ACTION_KINDS as readonly string[]).includes(item));
}

function nextKinds(value: unknown, kind: string, checked: boolean): string[] {
  const current = kindList(value);
  if (checked) return current.includes(kind) ? current : [...current, kind];
  return current.filter((item) => item !== kind);
}

function TemplateField({
  label,
  saved,
  max,
  liveValues,
  onCommit,
}: {
  label: string;
  saved: string;
  max: number;
  liveValues?: Partial<Record<LiveValueKey, string>>;
  onCommit: (value: string) => Promise<void>;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(saved);
  useEffect(() => {
    setDraft(saved);
  }, [saved]);
  const preview = previewLiveLine(draft, liveValues ?? {});
  return (
    <>
      <label>
        {label}
        <input
          ref={ref}
          type="text"
          maxLength={max}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void onCommit(draft)}
        />
      </label>
      <label>
        Insert value
        <select
          aria-label={`Insert value into ${label}`}
          value=""
          onChange={(event) => {
            const key = event.target.value;
            const node = ref.current;
            const start = node?.selectionStart ?? draft.length;
            const end = node?.selectionEnd ?? start;
            const next = insertLivePlaceholder(draft, key, start, end, max);
            if (!next) return;
            setDraft(next.text);
            void onCommit(next.text);
            requestAnimationFrame(() => {
              const input = ref.current;
              if (!input) return;
              input.focus();
              input.setSelectionRange(next.caret, next.caret);
            });
          }}
        >
          <option value="">Choose a value</option>
          {LIVE_INSERT_GROUPS.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.rows.map((row) => (
                <option key={row.key} value={row.key} disabled={!row.insert}>{row.label}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <p className="form-note">Preview: {preview}</p>
    </>
  );
}
