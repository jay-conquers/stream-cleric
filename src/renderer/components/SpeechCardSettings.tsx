import { useEffect, useRef, useState } from "react";
import { allows, api } from "../api";
import { CheckRow } from "./CheckRow";
import { ColorField } from "./ColorField";
import { FontPicker, useFontChoices, type FontChoice } from "./FontPicker";
import { SliderField } from "./SliderField";
import { ttsBoxShadow, ttsFillBackground, ttsOutline, ttsTextShadow } from "../../shared/tts-card-style";
import { DEFAULT_BUILTIN_TTS, type BuiltinTtsSettings } from "../../shared/tts-builtin";
import type { TtsPanel } from "../../shared/tts";


/** The card editor's draft: every editable field in one object. Numeric
 * fields ride as strings, exactly as the inputs keep them; the plate
 * opacity rides as a whole percent. */
interface CardDraft {
  cardFontId: string;
  cardSmoothing: boolean;
  cardImagePath: string;
  cardX: string;
  cardY: string;
  cardWidth: string;
  cardFontSize: string;
  cardColor: string;
  cardAlign: "left" | "center" | "right";
  cardTextX: string;
  cardTextY: string;
  cardTextWidth: string;
  cardNameSize: string;
  cardPlateBorderWidth: string;
  cardPlatePadding: string;
  cardPlateMaxWidth: string;
  cardPlateOpacity: string;
  cardPlateRadius: string;
  cardOutlineWidth: string;
  cardInsetWidth: string;
  cardShadowOffset: string;
  cardBadgeSize: string;
  cardLineHeight: string;
  cardProgressHeight: string;
}

function cardDraftFrom(saved: BuiltinTtsSettings): CardDraft {
  return {
    cardFontId: saved.cardFontId,
    cardSmoothing: saved.cardSmoothing,
    cardImagePath: saved.cardImagePath,
    cardX: String(saved.cardX),
    cardY: String(saved.cardY),
    cardWidth: String(saved.cardWidth),
    cardFontSize: String(saved.cardFontSize),
    cardColor: saved.cardColor,
    cardAlign: saved.cardAlign,
    cardTextX: String(saved.cardTextX),
    cardTextY: String(saved.cardTextY),
    cardTextWidth: String(saved.cardTextWidth),
    cardNameSize: String(saved.cardNameSize),
    cardPlateBorderWidth: String(saved.cardPlateBorderWidth),
    cardPlatePadding: String(saved.cardPlatePadding),
    cardPlateMaxWidth: String(saved.cardPlateMaxWidth),
    cardPlateOpacity: String(Math.round(saved.cardPlateOpacity * 100)),
    cardPlateRadius: String(saved.cardPlateRadius),
    cardOutlineWidth: String(saved.cardOutlineWidth),
    cardInsetWidth: String(saved.cardInsetWidth),
    cardShadowOffset: String(saved.cardShadowOffset),
    cardBadgeSize: String(saved.cardBadgeSize),
    cardLineHeight: String(saved.cardLineHeight),
    cardProgressHeight: String(saved.cardProgressHeight),
  };
}

/**
 * Speech overlay card appearance. Writes the same `tts.json` card keys the Speech page used.
 */
export function SpeechCardSettings({
  saved,
  busy = false,
  fonts,
  run,
}: {
  saved: BuiltinTtsSettings;
  busy?: boolean;
  fonts?: readonly FontChoice[];
  run: (work: () => Promise<TtsPanel>) => Promise<void>;
}) {
  const installed = useFontChoices(fonts);
  const [draft, setDraft] = useState<CardDraft>(() => cardDraftFrom(saved));
  const [cardPreview, setCardPreview] = useState("");
  const edited = useRef<Partial<CardDraft>>({});

  // One draft object for every card field. Fields the user has touched keep
  // their draft value when a new saved panel arrives; the rest resync.
  useEffect(() => {
    setDraft({ ...cardDraftFrom(saved), ...edited.current });
  }, [saved]);

  function edit<K extends keyof CardDraft>(key: K, value: CardDraft[K]): void {
    edited.current = { ...edited.current, [key]: value };
    setDraft((current) => ({ ...current, [key]: value }));
  }

  useEffect(() => {
    if (!saved.cardImagePath) {
      setCardPreview("");
      return;
    }
    let cancelled = false;
    void api()?.readTtsCardImage().then((file) => {
      if (cancelled) return;
      if (!file) {
        setCardPreview("");
        return;
      }
      const bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array();
      setCardPreview(bytesToDataUrl(bytes, file.mime));
    }).catch(() => {
      if (!cancelled) setCardPreview("");
    });
    return () => {
      cancelled = true;
    };
  }, [saved.cardImagePath]);

  function commit(patch: Parameters<NonNullable<ReturnType<typeof api>>["saveTtsSettings"]>[0]): void {
    void run(() => api()!.saveTtsSettings(patch));
  }

  return (
    <section className="tts-card-settings" data-testid="tts-card-settings">
        <h3>Text card</h3>
        <p className="form-note">Shows while a line is speaking.</p>
        <CheckRow checked={saved.cardShow} disabled={busy} onChange={(cardShow) => void run(() => api()!.saveTtsSettings({ cardShow }))}>
          Show the card
        </CheckRow>
        <div className="custom-offset">
          <SliderField label="Text size" min={12} max={160} step={1} value={draft.cardFontSize} onDraft={(next) => { edit("cardFontSize", next); }} onCommit={(value) => commit({ cardFontSize: value })} />
          <ColorField label="Text color" value={draft.cardColor} onChange={(value) => { edit("cardColor", value); commit({ cardColor: value }); }} />
        </div>
        <p className="form-note">Card on the overlay. Horizontal 50 is the center. Vertical is the distance from the top.</p>
        <div className="custom-offset">
          <SliderField label="Horizontal" testId="tts-card-x" min={0} max={100} step={1} value={draft.cardX} onDraft={(next) => { edit("cardX", next); }} onCommit={(value) => commit({ cardX: value })} />
          <SliderField label="From top" testId="tts-card-y" min={0} max={90} step={1} value={draft.cardY} onDraft={(next) => { edit("cardY", next); }} onCommit={(value) => commit({ cardY: value })} />
          <SliderField label="Width" min={10} max={100} step={1} value={draft.cardWidth} onDraft={(next) => { edit("cardWidth", next); }} onCommit={(value) => commit({ cardWidth: value })} />
        </div>
        <details className="more-disclosure" data-testid="tts-card-advanced">
          <summary>Advanced</summary>
          <PathField
            label="Card image"
            value={draft.cardImagePath}
            onChange={(value) => { edit("cardImagePath", value); }}
            onPicked={(file) => commit({ cardImagePath: file })}
            kind="image"
            onClear={draft.cardImagePath ? () => { edit("cardImagePath", ""); commit({ cardImagePath: "" }); } : undefined}
            clearLabel="Remove image"
          />
          <div className="form-actions">
            <button
              type="button"
              className="ghost"
              onClick={() => {
                const resetDraft: Partial<CardDraft> = {
                  cardImagePath: "",
                  cardX: "50",
                  cardY: "8",
                  cardWidth: "70",
                  cardFontSize: "42",
                  cardColor: "#ffffff",
                  cardAlign: "center",
                  cardTextX: "50",
                  cardTextY: "50",
                  cardTextWidth: "90",
                  cardNameSize: String(DEFAULT_BUILTIN_TTS.cardNameSize),
                  cardPlateBorderWidth: String(DEFAULT_BUILTIN_TTS.cardPlateBorderWidth),
                  cardPlatePadding: String(DEFAULT_BUILTIN_TTS.cardPlatePadding),
                  cardPlateMaxWidth: String(DEFAULT_BUILTIN_TTS.cardPlateMaxWidth),
                  cardPlateOpacity: String(Math.round(DEFAULT_BUILTIN_TTS.cardPlateOpacity * 100)),
                  cardPlateRadius: String(DEFAULT_BUILTIN_TTS.cardPlateRadius),
                  cardOutlineWidth: String(DEFAULT_BUILTIN_TTS.cardOutlineWidth),
                  cardInsetWidth: String(DEFAULT_BUILTIN_TTS.cardInsetWidth),
                  cardShadowOffset: String(DEFAULT_BUILTIN_TTS.cardShadowOffset),
                  cardBadgeSize: String(DEFAULT_BUILTIN_TTS.cardBadgeSize),
                  cardLineHeight: String(DEFAULT_BUILTIN_TTS.cardLineHeight),
                  cardProgressHeight: String(DEFAULT_BUILTIN_TTS.cardProgressHeight),
                };
                edited.current = { ...edited.current, ...resetDraft };
                setDraft((current) => ({ ...current, ...resetDraft }));
                void run(() => api()!.saveTtsSettings({
                  cardImagePath: "",
                  cardX: DEFAULT_BUILTIN_TTS.cardX,
                  cardY: DEFAULT_BUILTIN_TTS.cardY,
                  cardWidth: DEFAULT_BUILTIN_TTS.cardWidth,
                  cardFontSize: DEFAULT_BUILTIN_TTS.cardFontSize,
                  cardColor: DEFAULT_BUILTIN_TTS.cardColor,
                  cardAlign: DEFAULT_BUILTIN_TTS.cardAlign,
                  cardTextX: DEFAULT_BUILTIN_TTS.cardTextX,
                  cardTextY: DEFAULT_BUILTIN_TTS.cardTextY,
                  cardTextWidth: DEFAULT_BUILTIN_TTS.cardTextWidth,
                  cardShow: DEFAULT_BUILTIN_TTS.cardShow,
                  cardNameLayout: DEFAULT_BUILTIN_TTS.cardNameLayout,
                  cardNameColor: DEFAULT_BUILTIN_TTS.cardNameColor,
                  cardNameSize: DEFAULT_BUILTIN_TTS.cardNameSize,
                  cardPlate: DEFAULT_BUILTIN_TTS.cardPlate,
                  cardPlateFill: DEFAULT_BUILTIN_TTS.cardPlateFill,
                  cardPlateBorder: DEFAULT_BUILTIN_TTS.cardPlateBorder,
                  cardPlateBorderWidth: DEFAULT_BUILTIN_TTS.cardPlateBorderWidth,
                  cardPlatePadding: DEFAULT_BUILTIN_TTS.cardPlatePadding,
                  cardPlateMaxWidth: DEFAULT_BUILTIN_TTS.cardPlateMaxWidth,
                  cardPlateOpacity: DEFAULT_BUILTIN_TTS.cardPlateOpacity,
                  cardPlateRadius: DEFAULT_BUILTIN_TTS.cardPlateRadius,
                  cardWidthMode: DEFAULT_BUILTIN_TTS.cardWidthMode,
                  cardOutline: DEFAULT_BUILTIN_TTS.cardOutline,
                  cardOutlineColor: DEFAULT_BUILTIN_TTS.cardOutlineColor,
                  cardOutlineWidth: DEFAULT_BUILTIN_TTS.cardOutlineWidth,
                  cardInset: DEFAULT_BUILTIN_TTS.cardInset,
                  cardInsetColor: DEFAULT_BUILTIN_TTS.cardInsetColor,
                  cardInsetWidth: DEFAULT_BUILTIN_TTS.cardInsetWidth,
                  cardShadow: DEFAULT_BUILTIN_TTS.cardShadow,
                  cardShadowColor: DEFAULT_BUILTIN_TTS.cardShadowColor,
                  cardShadowOffset: DEFAULT_BUILTIN_TTS.cardShadowOffset,
                  cardBadge: DEFAULT_BUILTIN_TTS.cardBadge,
                  cardBadgeTwitch: DEFAULT_BUILTIN_TTS.cardBadgeTwitch,
                  cardBadgeYoutube: DEFAULT_BUILTIN_TTS.cardBadgeYoutube,
                  cardBadgeKick: DEFAULT_BUILTIN_TTS.cardBadgeKick,
                  cardBadgeTest: DEFAULT_BUILTIN_TTS.cardBadgeTest,
                  cardBadgeSize: DEFAULT_BUILTIN_TTS.cardBadgeSize,
                  cardBadgeColor: DEFAULT_BUILTIN_TTS.cardBadgeColor,
                  cardProgress: DEFAULT_BUILTIN_TTS.cardProgress,
                  cardProgressFill: DEFAULT_BUILTIN_TTS.cardProgressFill,
                  cardProgressTrack: DEFAULT_BUILTIN_TTS.cardProgressTrack,
                  cardProgressHeight: DEFAULT_BUILTIN_TTS.cardProgressHeight,
                  cardLineHeight: DEFAULT_BUILTIN_TTS.cardLineHeight,
                  cardMotion: DEFAULT_BUILTIN_TTS.cardMotion,
                  cardMotionStyle: DEFAULT_BUILTIN_TTS.cardMotionStyle,
                }));
              }}
            >
              Reset card
            </button>
          </div>
          <FontPicker
            fonts={installed}
            value={draft.cardFontId}
            smoothing={draft.cardSmoothing}
            onFont={(fontId) => { edit("cardFontId", fontId); commit({ cardFontId: fontId }); }}
            onSmoothing={(smoothing) => { edit("cardSmoothing", smoothing); commit({ cardSmoothing: smoothing }); }}
          />
          <div className="custom-offset">
            <SliderField label="Line spacing" testId="tts-line-height" min={1} max={2} step={0.05} value={draft.cardLineHeight} onDraft={(next) => { edit("cardLineHeight", next); }} onCommit={(value) => commit({ cardLineHeight: value })} />
            <label>
              Align
              <select value={draft.cardAlign} onChange={(event) => {
                const align = event.target.value === "left" || event.target.value === "right" ? event.target.value : "center";
                edit("cardAlign", align);
                commit({ cardAlign: align });
              }}>
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </label>
          </div>
          <p className="form-note">Text on the card image. These sit the words on the art. Without an image, the words are the card.</p>
          <div className="custom-offset">
            <SliderField label="Text horizontal" min={0} max={100} step={1} value={draft.cardTextX} onDraft={(next) => { edit("cardTextX", next); }} onCommit={(value) => commit({ cardTextX: value })} />
            <SliderField label="Text vertical" min={0} max={100} step={1} value={draft.cardTextY} onDraft={(next) => { edit("cardTextY", next); }} onCommit={(value) => commit({ cardTextY: value })} />
            <SliderField label="Text width" min={10} max={100} step={1} value={draft.cardTextWidth} onDraft={(next) => { edit("cardTextWidth", next); }} onCommit={(value) => commit({ cardTextWidth: value })} />
          </div>
          <label>
            Name and message
            <select
              value={saved.cardNameLayout}
              onChange={(event) => {
                const cardNameLayout = event.target.value === "name-above" || event.target.value === "message" ? event.target.value : "name-message";
                void run(() => api()!.saveTtsSettings({ cardNameLayout }));
              }}
            >
              <option value="name-above">Name above message</option>
              <option value="name-message">Name: message</option>
              <option value="message">Message only</option>
            </select>
          </label>
          <div className="custom-offset">
            <ColorField label="Name color" value={saved.cardNameColor} onChange={(cardNameColor) => void run(() => api()!.saveTtsSettings({ cardNameColor }))} />
            <SliderField label="Name size" min={12} max={160} step={1} value={draft.cardNameSize} onDraft={(next) => { edit("cardNameSize", next); }} onCommit={(value) => commit({ cardNameSize: value })} />
          </div>
          <p className="form-note">The name stays on one line and shortens with an ellipsis. The message wraps. Name color and size start from the body color and size.</p>
          <CheckRow checked={saved.cardPlate} disabled={busy} onChange={(cardPlate) => void run(() => api()!.saveTtsSettings({ cardPlate }))}>
            Colored plate
          </CheckRow>
          <p className="form-note">The plate is the card when there is no image. It also sits behind a transparent image. Padding is inside the border. Use 0 if the frame should meet the edge. Fill opacity at 100% is solid. A lower value lets the stream show through the fill. The border and the words stay solid.</p>
          <div className="custom-offset">
            <ColorField label="Fill" value={saved.cardPlateFill} onChange={(cardPlateFill) => void run(() => api()!.saveTtsSettings({ cardPlateFill }))} />
            <SliderField label="Fill opacity" testId="tts-fill-opacity" min={0} max={100} step={1} value={draft.cardPlateOpacity} suffix="%" onDraft={(next) => { edit("cardPlateOpacity", next); }} onCommit={(value) => commit({ cardPlateOpacity: value / 100 })} />
            <ColorField label="Border" value={saved.cardPlateBorder} onChange={(cardPlateBorder) => void run(() => api()!.saveTtsSettings({ cardPlateBorder }))} />
            <SliderField label="Border width" min={0} max={24} step={1} value={draft.cardPlateBorderWidth} onDraft={(next) => { edit("cardPlateBorderWidth", next); }} onCommit={(value) => commit({ cardPlateBorderWidth: value })} />
            <SliderField label="Corner radius" testId="tts-plate-radius" min={0} max={64} step={1} value={draft.cardPlateRadius} onDraft={(next) => { edit("cardPlateRadius", next); }} onCommit={(value) => commit({ cardPlateRadius: value })} />
            <SliderField label="Padding" min={0} max={80} step={1} value={draft.cardPlatePadding} onDraft={(next) => { edit("cardPlatePadding", next); }} onCommit={(value) => commit({ cardPlatePadding: value })} />
            <SliderField label="Plate max width" min={160} max={1600} step={1} value={draft.cardPlateMaxWidth} onDraft={(next) => { edit("cardPlateMaxWidth", next); }} onCommit={(value) => commit({ cardPlateMaxWidth: value })} />
          </div>
          <p className="form-note">0 on corner radius is a sharp corner. 8 is the rounded plate. Shrink to the line hugs a short line. Off, the card stays at its full width, up to the plate max width.</p>
          <CheckRow id="tts-width-fit" checked={saved.cardWidthMode === "fit"} disabled={busy} onChange={(on) => void run(() => api()!.saveTtsSettings({ cardWidthMode: on ? "fit" : "fixed" }))}>
            Shrink to the line
          </CheckRow>
          <CheckRow id="tts-outline" checked={saved.cardOutline} disabled={busy} onChange={(cardOutline) => void run(() => api()!.saveTtsSettings({ cardOutline }))}>
            Outer outline
          </CheckRow>
          <p className="form-note">A line outside the border. Off leaves the card as it is.</p>
          {saved.cardOutline ? (
            <div className="custom-offset">
              <ColorField label="Outline" value={saved.cardOutlineColor} onChange={(cardOutlineColor) => void run(() => api()!.saveTtsSettings({ cardOutlineColor }))} />
              <SliderField label="Outline width" testId="tts-outline-width" min={0} max={24} step={1} value={draft.cardOutlineWidth} onDraft={(next) => { edit("cardOutlineWidth", next); }} onCommit={(value) => commit({ cardOutlineWidth: value })} />
            </div>
          ) : null}
          <CheckRow id="tts-inset" checked={saved.cardInset} disabled={busy} onChange={(cardInset) => void run(() => api()!.saveTtsSettings({ cardInset }))}>
            Inner line
          </CheckRow>
          <p className="form-note">A line inside the border. Off leaves the card as it is.</p>
          {saved.cardInset ? (
            <div className="custom-offset">
              <ColorField label="Inner line" value={saved.cardInsetColor} onChange={(cardInsetColor) => void run(() => api()!.saveTtsSettings({ cardInsetColor }))} />
              <SliderField label="Inner width" testId="tts-inset-width" min={0} max={24} step={1} value={draft.cardInsetWidth} onDraft={(next) => { edit("cardInsetWidth", next); }} onCommit={(value) => commit({ cardInsetWidth: value })} />
            </div>
          ) : null}
          <label>
            Shadow
            <select
              data-testid="tts-shadow"
              value={saved.cardShadow}
              onChange={(event) => {
                const cardShadow = event.target.value === "hard" || event.target.value === "none" ? event.target.value : "soft";
                void run(() => api()!.saveTtsSettings({ cardShadow }));
              }}
            >
              <option value="soft">Soft</option>
              <option value="hard">Hard</option>
              <option value="none">None</option>
            </select>
          </label>
          <p className="form-note">Soft is the blurred shadow. Hard is a flat offset, 4px down and to the right in black until you change it. None removes the shadow.</p>
          {saved.cardShadow === "hard" ? (
            <div className="custom-offset">
              <ColorField label="Shadow" value={saved.cardShadowColor} onChange={(cardShadowColor) => void run(() => api()!.saveTtsSettings({ cardShadowColor }))} />
              <SliderField label="Shadow offset" testId="tts-shadow-offset" min={0} max={48} step={1} value={draft.cardShadowOffset} onDraft={(next) => { edit("cardShadowOffset", next); }} onCommit={(value) => commit({ cardShadowOffset: value })} />
            </div>
          ) : null}
          <CheckRow checked={saved.cardBadge} disabled={busy} onChange={(cardBadge) => void run(() => api()!.saveTtsSettings({ cardBadge }))}>
            Platform badge
          </CheckRow>
          <p className="form-note">A text chip to the left of the name. Twitch is TW, YouTube is YT, Kick is Kick, and a test line is TEST. Badge text starts at 12px in near-black.</p>
          <div className="custom-offset">
            <ColorField label="Twitch" value={saved.cardBadgeTwitch} onChange={(cardBadgeTwitch) => void run(() => api()!.saveTtsSettings({ cardBadgeTwitch }))} />
            <ColorField label="YouTube" value={saved.cardBadgeYoutube} onChange={(cardBadgeYoutube) => void run(() => api()!.saveTtsSettings({ cardBadgeYoutube }))} />
            <ColorField label="Kick" value={saved.cardBadgeKick} onChange={(cardBadgeKick) => void run(() => api()!.saveTtsSettings({ cardBadgeKick }))} />
            <ColorField label="Test" value={saved.cardBadgeTest} onChange={(cardBadgeTest) => void run(() => api()!.saveTtsSettings({ cardBadgeTest }))} />
            <SliderField label="Badge size" testId="tts-badge-size" min={10} max={28} step={1} value={draft.cardBadgeSize} onDraft={(next) => { edit("cardBadgeSize", next); }} onCommit={(value) => commit({ cardBadgeSize: value })} />
            <ColorField label="Badge text" value={saved.cardBadgeColor} onChange={(cardBadgeColor) => void run(() => api()!.saveTtsSettings({ cardBadgeColor }))} />
          </div>
          <CheckRow checked={saved.cardProgress} disabled={busy} onChange={(cardProgress) => void run(() => api()!.saveTtsSettings({ cardProgress }))}>
            Progress bar
          </CheckRow>
          <p className="form-note">The bar follows this line's audio and starts over for the next line. It hides with the card when the line ends.</p>
          <div className="custom-offset">
            <ColorField label="Bar fill" value={saved.cardProgressFill} onChange={(cardProgressFill) => void run(() => api()!.saveTtsSettings({ cardProgressFill }))} />
            <ColorField label="Bar track" value={saved.cardProgressTrack} onChange={(cardProgressTrack) => void run(() => api()!.saveTtsSettings({ cardProgressTrack }))} />
            <SliderField label="Thickness" min={2} max={24} step={1} value={draft.cardProgressHeight} onDraft={(next) => { edit("cardProgressHeight", next); }} onCommit={(value) => commit({ cardProgressHeight: value })} />
          </div>
          <CheckRow checked={saved.cardMotion} disabled={busy} onChange={(cardMotion) => void run(() => api()!.saveTtsSettings({ cardMotion }))}>
            Fade and slide
          </CheckRow>
          <label>
            Animation
            <select
              data-testid="tts-motion-style"
              value={saved.cardMotionStyle}
              onChange={(event) => {
                const cardMotionStyle = event.target.value === "stepped" ? "stepped" : "smooth";
                void run(() => api()!.saveTtsSettings({ cardMotionStyle }));
              }}
            >
              <option value="smooth">Smooth</option>
              <option value="stepped">Stepped</option>
            </select>
          </label>
          <p className="form-note">The card fades and slides a short way, about a quarter of a second, when it appears and when it hides. Smooth eases that move. Stepped jumps it in four steps. Turning fade and slide off stops both.</p>
        </details>
        <TtsCardPreview
          x={Number(draft.cardX)}
          y={Number(draft.cardY)}
          width={Number(draft.cardWidth)}
          fontSize={Number(draft.cardFontSize)}
          color={draft.cardColor}
          align={draft.cardAlign}
          textX={Number(draft.cardTextX)}
          textY={Number(draft.cardTextY)}
          textWidth={Number(draft.cardTextWidth)}
          imageUrl={cardPreview}
          nameLayout={saved.cardNameLayout}
          nameColor={saved.cardNameColor}
          nameSize={Number(draft.cardNameSize)}
          plate={saved.cardPlate}
          plateFill={saved.cardPlateFill}
          plateBorder={saved.cardPlateBorder}
          plateBorderWidth={Number(draft.cardPlateBorderWidth)}
          platePadding={Number(draft.cardPlatePadding)}
          plateMaxWidth={Number(draft.cardPlateMaxWidth)}
          plateOpacity={Number(draft.cardPlateOpacity) / 100}
          plateRadius={Number(draft.cardPlateRadius)}
          widthMode={saved.cardWidthMode}
          outline={saved.cardOutline}
          outlineColor={saved.cardOutlineColor}
          outlineWidth={Number(draft.cardOutlineWidth)}
          inset={saved.cardInset}
          insetColor={saved.cardInsetColor}
          insetWidth={Number(draft.cardInsetWidth)}
          shadow={saved.cardShadow}
          shadowColor={saved.cardShadowColor}
          shadowOffset={Number(draft.cardShadowOffset)}
          badge={saved.cardBadge}
          badgeColor={saved.cardBadgeTest}
          badgeSize={Number(draft.cardBadgeSize)}
          badgeTextColor={saved.cardBadgeColor}
          progress={saved.cardProgress}
          progressFill={saved.cardProgressFill}
          progressTrack={saved.cardProgressTrack}
          progressHeight={Number(draft.cardProgressHeight)}
          lineHeight={Number(draft.cardLineHeight)}
          motion={saved.cardMotion}
          motionStyle={saved.cardMotionStyle}
        />
    </section>
  );
}

/** Loads the saved speech card and writes it back through saveTtsSettings. */
export function SpeechCardHost({ fonts }: { fonts?: readonly FontChoice[] }) {
  const [panel, setPanel] = useState<TtsPanel | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api()?.ttsState().then(setPanel).catch(() => undefined);
  }, []);
  async function run(work: () => Promise<TtsPanel>): Promise<void> {
    setBusy(true);
    try {
      setPanel(await work());
    } finally {
      setBusy(false);
    }
  }
  if (!panel) return <p className="form-note" data-testid="speech-card-loading">Loading the speech card…</p>;
  return <SpeechCardSettings saved={panel.builtin} busy={busy} fonts={fonts} run={run} />;
}


export function PathField({
  label,
  value,
  onChange,
  kind,
  onClear,
  clearLabel,
  onPicked,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  kind: "piper" | "voice" | "font" | "image";
  onClear?: () => void;
  clearLabel?: string;
  onPicked?: (file: string) => void;
}) {
  return (
    <label>
      {label}
      <span className="file-row">
        <input value={value} onChange={(event) => onChange(event.target.value)} spellCheck={false} />
        {allows(api()?.capabilities, "filePicker") ? (
          <button
            type="button"
            className="ghost"
            onClick={() => {
              void api()?.pickMediaFile(kind).then((file) => {
                if (!file) return;
                onChange(file);
                onPicked?.(file);
              });
            }}
          >
            Browse
          </button>
        ) : null}
        {onClear ? (
          <button type="button" className="ghost" onClick={onClear}>
            {clearLabel || "Remove"}
          </button>
        ) : null}
      </span>
    </label>
  );
}

function TtsCardPreview({
  x,
  y,
  width,
  fontSize,
  color,
  align,
  textX,
  textY,
  textWidth,
  imageUrl,
  nameLayout,
  nameColor,
  nameSize,
  plate,
  plateFill,
  plateBorder,
  plateBorderWidth,
  platePadding,
  plateMaxWidth,
  plateOpacity,
  plateRadius,
  widthMode,
  outline,
  outlineColor,
  outlineWidth,
  inset,
  insetColor,
  insetWidth,
  shadow,
  shadowColor,
  shadowOffset,
  badge,
  badgeColor,
  badgeSize,
  badgeTextColor,
  progress,
  progressFill,
  progressTrack,
  progressHeight,
  lineHeight,
  motion,
  motionStyle,
}: {
  x: number;
  y: number;
  width: number;
  fontSize: number;
  color: string;
  align: "left" | "center" | "right";
  textX: number;
  textY: number;
  textWidth: number;
  imageUrl: string;
  nameLayout: "name-above" | "name-message" | "message";
  nameColor: string;
  nameSize: number;
  plate: boolean;
  plateFill: string;
  plateBorder: string;
  plateBorderWidth: number;
  platePadding: number;
  plateMaxWidth: number;
  plateOpacity: number;
  plateRadius: number;
  widthMode: "fixed" | "fit";
  outline: boolean;
  outlineColor: string;
  outlineWidth: number;
  inset: boolean;
  insetColor: string;
  insetWidth: number;
  shadow: "soft" | "hard" | "none";
  shadowColor: string;
  shadowOffset: number;
  badge: boolean;
  badgeColor: string;
  badgeSize: number;
  badgeTextColor: string;
  progress: boolean;
  progressFill: string;
  progressTrack: string;
  progressHeight: number;
  lineHeight: number;
  motion: boolean;
  motionStyle: "smooth" | "stepped";
}) {
  const scale = 0.28;
  const bodyPx = Math.max(8, Math.round((Number.isFinite(fontSize) ? fontSize : 42) * scale));
  const namePx = Math.max(8, Math.round((Number.isFinite(nameSize) ? nameSize : bodyPx / scale) * scale));
  const anchor = Number.isFinite(x) ? x : 50;
  const spacing = Number.isFinite(lineHeight) ? lineHeight : 1.25;
  const shadowStyle = shadow === "hard" || shadow === "none" ? shadow : "soft";
  const type = {
    fontWeight: 600,
    textAlign: align,
    textShadow: ttsTextShadow(shadowStyle),
    lineHeight: spacing,
  } as const;
  const justify = align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start";
  const sampleName = nameLayout === "message" ? "" : "Viewer";
  const sampleMessage = nameLayout === "name-message" && sampleName ? ": hello from the overlay" : "hello from the overlay";
  const fit = widthMode === "fit" && !imageUrl;
  const badgePx = Math.max(8, Math.round((Number.isFinite(badgeSize) ? badgeSize : 12) * (8 / 12)));
  const words = (
    <div style={{ ...type, width: fit ? "max-content" : "100%", maxWidth: "100%" }}>
      {badge || sampleName ? (
        <div style={{ display: "flex", alignItems: "center", gap: 4, width: fit ? "auto" : "100%", maxWidth: "100%", flexWrap: nameLayout === "name-message" ? "wrap" : "nowrap", justifyContent: justify }}>
          {badge ? (
            <span data-testid="tts-preview-badge" style={{ flex: "0 0 auto", color: badgeTextColor || "#111111", background: badgeColor, fontWeight: 700, fontSize: badgePx, lineHeight: 1.2, padding: "1px 4px", borderRadius: 3 }}>
              TEST
            </span>
          ) : null}
          {sampleName ? (
            <span style={{ ...type, color: nameColor, fontSize: namePx, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0, maxWidth: fit ? "none" : "100%" }}>
              {sampleName}
            </span>
          ) : null}
          {nameLayout === "name-message" ? (
            <span style={{ ...type, color, fontSize: bodyPx, flex: fit ? "0 1 auto" : "1 1 12em", whiteSpace: "normal", overflowWrap: "anywhere" }}>{sampleMessage}</span>
          ) : null}
        </div>
      ) : null}
      {nameLayout !== "name-message" ? (
        <div style={{ ...type, color, fontSize: bodyPx, whiteSpace: "normal", overflowWrap: "anywhere", marginTop: sampleName || badge ? 2 : 0 }}>{sampleMessage}</div>
      ) : null}
      {progress ? (
        <div data-testid="tts-preview-progress" style={{ width: "100%", height: Math.max(2, Math.round((Number.isFinite(progressHeight) ? progressHeight : 6) * scale)), background: progressTrack, marginTop: 4, overflow: "hidden" }}>
          <div style={{ width: "50%", height: "100%", background: progressFill }} />
        </div>
      ) : null}
    </div>
  );
  const radius = Math.round((Number.isFinite(plateRadius) ? plateRadius : 8) / 2);
  const plateStyle = plate
    ? {
        background: ttsFillBackground(plateFill, Number.isFinite(plateOpacity) ? plateOpacity : 1),
        border: `${Number.isFinite(plateBorderWidth) ? plateBorderWidth : 2}px solid ${plateBorder}`,
        padding: Math.max(0, Math.round((Number.isFinite(platePadding) ? platePadding : 16) * scale)),
        borderRadius: radius,
        boxSizing: "border-box" as const,
      }
    : { background: "transparent", borderRadius: radius };
  const widthPercent = Number.isFinite(width) ? width : 70;
  const maxPercent = ((Number.isFinite(plateMaxWidth) ? plateMaxWidth : 560) / 1920) * 100;
  const box = fit
    ? { width: "fit-content", maxWidth: `min(${widthPercent}%, ${maxPercent}%)` }
    : { width: `${widthPercent}%`, maxWidth: imageUrl ? "none" : `${maxPercent}%` };
  const chrome = {
    outline: ttsOutline(outline, Math.max(0, Math.round((Number.isFinite(outlineWidth) ? outlineWidth : 0) * scale)), outlineColor),
    outlineOffset: 0,
    boxShadow: ttsBoxShadow({
      inset,
      insetWidth: Math.max(0, Math.round((Number.isFinite(insetWidth) ? insetWidth : 0) * scale)),
      insetColor,
      shadow: shadowStyle,
      shadowOffset: Number.isFinite(shadowOffset) && shadowOffset > 0 ? Math.max(1, Math.round(shadowOffset * scale)) : 0,
      shadowColor,
    }),
  };
  return (
    <div>
      <div className="tts-card-preview" data-testid="tts-card-preview" aria-hidden="true">
        <div
          data-testid="tts-preview-box"
          style={{
            position: "absolute",
            left: `${anchor}%`,
            top: `${Number.isFinite(y) ? y : 8}%`,
            transform: `translateX(-${anchor}%)`,
            ...box,
          }}
        >
          <div
            data-testid="tts-preview-card"
            data-motion={motion ? motionStyle : "off"}
            className={motion ? "tts-preview-motion" : undefined}
            style={{
              ...plateStyle,
              ...chrome,
              ...type,
              color,
              width: fit ? "auto" : "100%",
            }}
          >
            {imageUrl ? (
              <div style={{ position: "relative" }}>
                <img src={imageUrl} alt="" />
                <div
                  style={{
                    position: "absolute",
                    left: `${textX}%`,
                    top: `${textY}%`,
                    width: `${textWidth}%`,
                    transform: `translate(-${textX}%, -${textY}%)`,
                    ...type,
                  }}
                >
                  {words}
                </div>
              </div>
            ) : (
              words
            )}
          </div>
        </div>
      </div>
      <p className="form-note">Preview of the 1920×1080 overlay. The stream uses the font file. This box shows size, color, and placement. The TEST badge and the half-full bar are samples so you can place them on the art. Smooth and Stepped play on this sample while fade and slide is on.</p>
    </div>
  );
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return `data:${mime};base64,${btoa(binary)}`;
}
