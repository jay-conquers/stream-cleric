import { useEffect, useRef, useState } from "react";
import { allows, api } from "../api";
import { CheckRow } from "./CheckRow";
import { ColorField } from "./ColorField";
import { FontPicker, useFontChoices, type FontChoice } from "./FontPicker";
import { ttsBoxShadow, ttsFillBackground, ttsOutline, ttsTextShadow } from "../../shared/tts-card-style";
import { DEFAULT_BUILTIN_TTS, type BuiltinTtsSettings } from "../../shared/tts-builtin";
import type { TtsPanel } from "../../shared/tts";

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
  const [cardFontId, setCardFontId] = useState(saved.cardFontId);
  const [cardSmoothing, setCardSmoothing] = useState(saved.cardSmoothing);
  const [cardImagePath, setCardImagePath] = useState(saved.cardImagePath);
  const [cardX, setCardX] = useState(String(saved.cardX));
  const [cardY, setCardY] = useState(String(saved.cardY));
  const [cardWidth, setCardWidth] = useState(String(saved.cardWidth));
  const [cardFontSize, setCardFontSize] = useState(String(saved.cardFontSize));
  const [cardColor, setCardColor] = useState(saved.cardColor);
  const [cardAlign, setCardAlign] = useState(saved.cardAlign);
  const [cardTextX, setCardTextX] = useState(String(saved.cardTextX));
  const [cardTextY, setCardTextY] = useState(String(saved.cardTextY));
  const [cardTextWidth, setCardTextWidth] = useState(String(saved.cardTextWidth));
  const [cardNameSize, setCardNameSize] = useState(String(saved.cardNameSize));
  const [cardPlateBorderWidth, setCardPlateBorderWidth] = useState(String(saved.cardPlateBorderWidth));
  const [cardPlatePadding, setCardPlatePadding] = useState(String(saved.cardPlatePadding));
  const [cardPlateMaxWidth, setCardPlateMaxWidth] = useState(String(saved.cardPlateMaxWidth));
  const [cardPlateOpacity, setCardPlateOpacity] = useState(String(Math.round(saved.cardPlateOpacity * 100)));
  const [cardPlateRadius, setCardPlateRadius] = useState(String(saved.cardPlateRadius));
  const [cardOutlineWidth, setCardOutlineWidth] = useState(String(saved.cardOutlineWidth));
  const [cardInsetWidth, setCardInsetWidth] = useState(String(saved.cardInsetWidth));
  const [cardShadowOffset, setCardShadowOffset] = useState(String(saved.cardShadowOffset));
  const [cardBadgeSize, setCardBadgeSize] = useState(String(saved.cardBadgeSize));
  const [cardLineHeight, setCardLineHeight] = useState(String(saved.cardLineHeight));
  const [cardProgressHeight, setCardProgressHeight] = useState(String(saved.cardProgressHeight));
  const [cardPreview, setCardPreview] = useState("");
  const edited = useRef(new Set<string>());

  useEffect(() => {
    const skip = edited.current;
    if (!skip.has("cardFontId")) setCardFontId(saved.cardFontId);
    if (!skip.has("cardSmoothing")) setCardSmoothing(saved.cardSmoothing);
    if (!skip.has("cardImagePath")) setCardImagePath(saved.cardImagePath);
    if (!skip.has("cardX")) setCardX(String(saved.cardX));
    if (!skip.has("cardY")) setCardY(String(saved.cardY));
    if (!skip.has("cardWidth")) setCardWidth(String(saved.cardWidth));
    if (!skip.has("cardFontSize")) setCardFontSize(String(saved.cardFontSize));
    if (!skip.has("cardColor")) setCardColor(saved.cardColor);
    if (!skip.has("cardAlign")) setCardAlign(saved.cardAlign);
    if (!skip.has("cardTextX")) setCardTextX(String(saved.cardTextX));
    if (!skip.has("cardTextY")) setCardTextY(String(saved.cardTextY));
    if (!skip.has("cardTextWidth")) setCardTextWidth(String(saved.cardTextWidth));
    if (!skip.has("cardNameSize")) setCardNameSize(String(saved.cardNameSize));
    if (!skip.has("cardPlateBorderWidth")) setCardPlateBorderWidth(String(saved.cardPlateBorderWidth));
    if (!skip.has("cardPlatePadding")) setCardPlatePadding(String(saved.cardPlatePadding));
    if (!skip.has("cardPlateMaxWidth")) setCardPlateMaxWidth(String(saved.cardPlateMaxWidth));
    if (!skip.has("cardPlateOpacity")) setCardPlateOpacity(String(Math.round(saved.cardPlateOpacity * 100)));
    if (!skip.has("cardPlateRadius")) setCardPlateRadius(String(saved.cardPlateRadius));
    if (!skip.has("cardOutlineWidth")) setCardOutlineWidth(String(saved.cardOutlineWidth));
    if (!skip.has("cardInsetWidth")) setCardInsetWidth(String(saved.cardInsetWidth));
    if (!skip.has("cardShadowOffset")) setCardShadowOffset(String(saved.cardShadowOffset));
    if (!skip.has("cardBadgeSize")) setCardBadgeSize(String(saved.cardBadgeSize));
    if (!skip.has("cardLineHeight")) setCardLineHeight(String(saved.cardLineHeight));
    if (!skip.has("cardProgressHeight")) setCardProgressHeight(String(saved.cardProgressHeight));
  }, [saved]);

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

  function touch(key: string): void {
    edited.current.add(key);
  }

  function commit(patch: Parameters<NonNullable<ReturnType<typeof api>>["saveTtsSettings"]>[0], key: string): void {
    touch(key);
    void run(() => api()!.saveTtsSettings(patch));
  }

  return (
    <section className="tts-card-settings" data-testid="tts-card-settings">
        <h3>Text card</h3>
        <p className="form-note">Shows while a line is speaking.</p>
        <CheckRow checked={saved.cardShow} disabled={busy} onChange={(cardShow) => void run(() => api()!.saveTtsSettings({ cardShow }))}>
          Show the card
        </CheckRow>
        <PathField
          label="Card image"
          value={cardImagePath}
          onChange={(value) => { touch("cardImagePath"); setCardImagePath(value); }}
          onPicked={(file) => commit({ cardImagePath: file }, "cardImagePath")}
          kind="image"
          onClear={cardImagePath ? () => { setCardImagePath(""); commit({ cardImagePath: "" }, "cardImagePath"); } : undefined}
          clearLabel="Remove image"
        />
        <div className="form-actions">
          <button
            type="button"
            className="ghost"
            onClick={() => {
              setCardImagePath("");
              setCardX("50");
              setCardY("8");
              setCardWidth("70");
              setCardFontSize("42");
              setCardColor("#ffffff");
              setCardAlign("center");
              setCardTextX("50");
              setCardTextY("50");
              setCardTextWidth("90");
              setCardNameSize(String(DEFAULT_BUILTIN_TTS.cardNameSize));
              setCardPlateBorderWidth(String(DEFAULT_BUILTIN_TTS.cardPlateBorderWidth));
              setCardPlatePadding(String(DEFAULT_BUILTIN_TTS.cardPlatePadding));
              setCardPlateMaxWidth(String(DEFAULT_BUILTIN_TTS.cardPlateMaxWidth));
              setCardPlateOpacity(String(Math.round(DEFAULT_BUILTIN_TTS.cardPlateOpacity * 100)));
              setCardPlateRadius(String(DEFAULT_BUILTIN_TTS.cardPlateRadius));
              setCardOutlineWidth(String(DEFAULT_BUILTIN_TTS.cardOutlineWidth));
              setCardInsetWidth(String(DEFAULT_BUILTIN_TTS.cardInsetWidth));
              setCardShadowOffset(String(DEFAULT_BUILTIN_TTS.cardShadowOffset));
              setCardBadgeSize(String(DEFAULT_BUILTIN_TTS.cardBadgeSize));
              setCardLineHeight(String(DEFAULT_BUILTIN_TTS.cardLineHeight));
              setCardProgressHeight(String(DEFAULT_BUILTIN_TTS.cardProgressHeight));
              for (const key of ["cardImagePath", "cardX", "cardY", "cardWidth", "cardFontSize", "cardColor", "cardAlign", "cardTextX", "cardTextY", "cardTextWidth", "cardNameSize", "cardPlateBorderWidth", "cardPlatePadding", "cardPlateMaxWidth", "cardPlateOpacity", "cardPlateRadius", "cardOutlineWidth", "cardInsetWidth", "cardShadowOffset", "cardBadgeSize", "cardLineHeight", "cardProgressHeight"]) touch(key);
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
          value={cardFontId}
          smoothing={cardSmoothing}
          onFont={(fontId) => { setCardFontId(fontId); commit({ cardFontId: fontId }, "cardFontId"); }}
          onSmoothing={(smoothing) => { setCardSmoothing(smoothing); commit({ cardSmoothing: smoothing }, "cardSmoothing"); }}
        />
        <div className="custom-offset">
          <label>Text size<input type="range" min="12" max="160" step="1" value={cardFontSize} onChange={(event) => { touch("cardFontSize"); setCardFontSize(event.target.value); }} onPointerUp={(event) => commit({ cardFontSize: Number(event.currentTarget.value) }, "cardFontSize")} onKeyUp={(event) => commit({ cardFontSize: Number(event.currentTarget.value) }, "cardFontSize")} />{cardFontSize}</label>
          <label>Line spacing<input type="range" min="1" max="2" step="0.05" data-testid="tts-line-height" value={cardLineHeight} onChange={(event) => { touch("cardLineHeight"); setCardLineHeight(event.target.value); }} onPointerUp={(event) => commit({ cardLineHeight: Number(event.currentTarget.value) }, "cardLineHeight")} onKeyUp={(event) => commit({ cardLineHeight: Number(event.currentTarget.value) }, "cardLineHeight")} />{cardLineHeight}</label>
          <ColorField label="Text color" value={cardColor} onChange={(value) => { setCardColor(value); commit({ cardColor: value }, "cardColor"); }} />
          <label>
            Align
            <select value={cardAlign} onChange={(event) => {
              const align = event.target.value === "left" || event.target.value === "right" ? event.target.value : "center";
              setCardAlign(align);
              commit({ cardAlign: align }, "cardAlign");
            }}>
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
            </select>
          </label>
        </div>
        <p className="form-note">Card on the overlay. Horizontal 50 is the center. Vertical is the distance from the top.</p>
        <div className="custom-offset">
          <label>Horizontal<input type="range" min="0" max="100" step="1" data-testid="tts-card-x" value={cardX} onChange={(event) => { touch("cardX"); setCardX(event.target.value); }} onPointerUp={(event) => commit({ cardX: Number(event.currentTarget.value) }, "cardX")} onKeyUp={(event) => commit({ cardX: Number(event.currentTarget.value) }, "cardX")} />{cardX}</label>
          <label>From top<input type="range" min="0" max="90" step="1" data-testid="tts-card-y" value={cardY} onChange={(event) => { touch("cardY"); setCardY(event.target.value); }} onPointerUp={(event) => commit({ cardY: Number(event.currentTarget.value) }, "cardY")} onKeyUp={(event) => commit({ cardY: Number(event.currentTarget.value) }, "cardY")} />{cardY}</label>
          <label>Width<input type="range" min="10" max="100" step="1" value={cardWidth} onChange={(event) => { touch("cardWidth"); setCardWidth(event.target.value); }} onPointerUp={(event) => commit({ cardWidth: Number(event.currentTarget.value) }, "cardWidth")} onKeyUp={(event) => commit({ cardWidth: Number(event.currentTarget.value) }, "cardWidth")} />{cardWidth}</label>
        </div>
        <p className="form-note">Text on the card image. These sit the words on the art. Without an image, the words are the card.</p>
        <div className="custom-offset">
          <label>Text horizontal<input type="range" min="0" max="100" step="1" value={cardTextX} onChange={(event) => { touch("cardTextX"); setCardTextX(event.target.value); }} onPointerUp={(event) => commit({ cardTextX: Number(event.currentTarget.value) }, "cardTextX")} onKeyUp={(event) => commit({ cardTextX: Number(event.currentTarget.value) }, "cardTextX")} />{cardTextX}</label>
          <label>Text vertical<input type="range" min="0" max="100" step="1" value={cardTextY} onChange={(event) => { touch("cardTextY"); setCardTextY(event.target.value); }} onPointerUp={(event) => commit({ cardTextY: Number(event.currentTarget.value) }, "cardTextY")} onKeyUp={(event) => commit({ cardTextY: Number(event.currentTarget.value) }, "cardTextY")} />{cardTextY}</label>
          <label>Text width<input type="range" min="10" max="100" step="1" value={cardTextWidth} onChange={(event) => { touch("cardTextWidth"); setCardTextWidth(event.target.value); }} onPointerUp={(event) => commit({ cardTextWidth: Number(event.currentTarget.value) }, "cardTextWidth")} onKeyUp={(event) => commit({ cardTextWidth: Number(event.currentTarget.value) }, "cardTextWidth")} />{cardTextWidth}</label>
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
          <label>Name size<input type="range" min="12" max="160" step="1" value={cardNameSize} onChange={(event) => { touch("cardNameSize"); setCardNameSize(event.target.value); }} onPointerUp={(event) => commit({ cardNameSize: Number(event.currentTarget.value) }, "cardNameSize")} onKeyUp={(event) => commit({ cardNameSize: Number(event.currentTarget.value) }, "cardNameSize")} />{cardNameSize}</label>
        </div>
        <p className="form-note">The name stays on one line and shortens with an ellipsis. The message wraps. Name color and size start from the body color and size.</p>
        <CheckRow checked={saved.cardPlate} disabled={busy} onChange={(cardPlate) => void run(() => api()!.saveTtsSettings({ cardPlate }))}>
          Colored plate
        </CheckRow>
        <p className="form-note">The plate is the card when there is no image. It also sits behind a transparent image. Padding is inside the border. Use 0 if the frame should meet the edge. Fill opacity at 100% is solid. A lower value lets the stream show through the fill. The border and the words stay solid.</p>
        <div className="custom-offset">
          <ColorField label="Fill" value={saved.cardPlateFill} onChange={(cardPlateFill) => void run(() => api()!.saveTtsSettings({ cardPlateFill }))} />
          <label>Fill opacity<input type="range" min="0" max="100" step="1" data-testid="tts-fill-opacity" value={cardPlateOpacity} onChange={(event) => { touch("cardPlateOpacity"); setCardPlateOpacity(event.target.value); }} onPointerUp={(event) => commit({ cardPlateOpacity: Number(event.currentTarget.value) / 100 }, "cardPlateOpacity")} onKeyUp={(event) => commit({ cardPlateOpacity: Number(event.currentTarget.value) / 100 }, "cardPlateOpacity")} />{cardPlateOpacity}%</label>
          <ColorField label="Border" value={saved.cardPlateBorder} onChange={(cardPlateBorder) => void run(() => api()!.saveTtsSettings({ cardPlateBorder }))} />
          <label>Border width<input type="range" min="0" max="24" step="1" value={cardPlateBorderWidth} onChange={(event) => { touch("cardPlateBorderWidth"); setCardPlateBorderWidth(event.target.value); }} onPointerUp={(event) => commit({ cardPlateBorderWidth: Number(event.currentTarget.value) }, "cardPlateBorderWidth")} onKeyUp={(event) => commit({ cardPlateBorderWidth: Number(event.currentTarget.value) }, "cardPlateBorderWidth")} />{cardPlateBorderWidth}</label>
          <label>Corner radius<input type="range" min="0" max="64" step="1" data-testid="tts-plate-radius" value={cardPlateRadius} onChange={(event) => { touch("cardPlateRadius"); setCardPlateRadius(event.target.value); }} onPointerUp={(event) => commit({ cardPlateRadius: Number(event.currentTarget.value) }, "cardPlateRadius")} onKeyUp={(event) => commit({ cardPlateRadius: Number(event.currentTarget.value) }, "cardPlateRadius")} />{cardPlateRadius}</label>
          <label>Padding<input type="range" min="0" max="80" step="1" value={cardPlatePadding} onChange={(event) => { touch("cardPlatePadding"); setCardPlatePadding(event.target.value); }} onPointerUp={(event) => commit({ cardPlatePadding: Number(event.currentTarget.value) }, "cardPlatePadding")} onKeyUp={(event) => commit({ cardPlatePadding: Number(event.currentTarget.value) }, "cardPlatePadding")} />{cardPlatePadding}</label>
          <label>Plate max width<input type="range" min="160" max="1600" step="1" value={cardPlateMaxWidth} onChange={(event) => { touch("cardPlateMaxWidth"); setCardPlateMaxWidth(event.target.value); }} onPointerUp={(event) => commit({ cardPlateMaxWidth: Number(event.currentTarget.value) }, "cardPlateMaxWidth")} onKeyUp={(event) => commit({ cardPlateMaxWidth: Number(event.currentTarget.value) }, "cardPlateMaxWidth")} />{cardPlateMaxWidth}</label>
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
            <label>Outline width<input type="range" min="0" max="24" step="1" data-testid="tts-outline-width" value={cardOutlineWidth} onChange={(event) => { touch("cardOutlineWidth"); setCardOutlineWidth(event.target.value); }} onPointerUp={(event) => commit({ cardOutlineWidth: Number(event.currentTarget.value) }, "cardOutlineWidth")} onKeyUp={(event) => commit({ cardOutlineWidth: Number(event.currentTarget.value) }, "cardOutlineWidth")} />{cardOutlineWidth}</label>
          </div>
        ) : null}
        <CheckRow id="tts-inset" checked={saved.cardInset} disabled={busy} onChange={(cardInset) => void run(() => api()!.saveTtsSettings({ cardInset }))}>
          Inner line
        </CheckRow>
        <p className="form-note">A line inside the border. Off leaves the card as it is.</p>
        {saved.cardInset ? (
          <div className="custom-offset">
            <ColorField label="Inner line" value={saved.cardInsetColor} onChange={(cardInsetColor) => void run(() => api()!.saveTtsSettings({ cardInsetColor }))} />
            <label>Inner width<input type="range" min="0" max="24" step="1" data-testid="tts-inset-width" value={cardInsetWidth} onChange={(event) => { touch("cardInsetWidth"); setCardInsetWidth(event.target.value); }} onPointerUp={(event) => commit({ cardInsetWidth: Number(event.currentTarget.value) }, "cardInsetWidth")} onKeyUp={(event) => commit({ cardInsetWidth: Number(event.currentTarget.value) }, "cardInsetWidth")} />{cardInsetWidth}</label>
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
            <label>Shadow offset<input type="range" min="0" max="48" step="1" data-testid="tts-shadow-offset" value={cardShadowOffset} onChange={(event) => { touch("cardShadowOffset"); setCardShadowOffset(event.target.value); }} onPointerUp={(event) => commit({ cardShadowOffset: Number(event.currentTarget.value) }, "cardShadowOffset")} onKeyUp={(event) => commit({ cardShadowOffset: Number(event.currentTarget.value) }, "cardShadowOffset")} />{cardShadowOffset}</label>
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
          <label>Badge size<input type="range" min="10" max="28" step="1" data-testid="tts-badge-size" value={cardBadgeSize} onChange={(event) => { touch("cardBadgeSize"); setCardBadgeSize(event.target.value); }} onPointerUp={(event) => commit({ cardBadgeSize: Number(event.currentTarget.value) }, "cardBadgeSize")} onKeyUp={(event) => commit({ cardBadgeSize: Number(event.currentTarget.value) }, "cardBadgeSize")} />{cardBadgeSize}</label>
          <ColorField label="Badge text" value={saved.cardBadgeColor} onChange={(cardBadgeColor) => void run(() => api()!.saveTtsSettings({ cardBadgeColor }))} />
        </div>
        <CheckRow checked={saved.cardProgress} disabled={busy} onChange={(cardProgress) => void run(() => api()!.saveTtsSettings({ cardProgress }))}>
          Progress bar
        </CheckRow>
        <p className="form-note">The bar follows this line's audio and starts over for the next line. It hides with the card when the line ends.</p>
        <div className="custom-offset">
          <ColorField label="Bar fill" value={saved.cardProgressFill} onChange={(cardProgressFill) => void run(() => api()!.saveTtsSettings({ cardProgressFill }))} />
          <ColorField label="Bar track" value={saved.cardProgressTrack} onChange={(cardProgressTrack) => void run(() => api()!.saveTtsSettings({ cardProgressTrack }))} />
          <label>Thickness<input type="range" min="2" max="24" step="1" value={cardProgressHeight} onChange={(event) => { touch("cardProgressHeight"); setCardProgressHeight(event.target.value); }} onPointerUp={(event) => commit({ cardProgressHeight: Number(event.currentTarget.value) }, "cardProgressHeight")} onKeyUp={(event) => commit({ cardProgressHeight: Number(event.currentTarget.value) }, "cardProgressHeight")} />{cardProgressHeight}</label>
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
        <TtsCardPreview
          x={Number(cardX)}
          y={Number(cardY)}
          width={Number(cardWidth)}
          fontSize={Number(cardFontSize)}
          color={cardColor}
          align={cardAlign}
          textX={Number(cardTextX)}
          textY={Number(cardTextY)}
          textWidth={Number(cardTextWidth)}
          imageUrl={cardPreview}
          nameLayout={saved.cardNameLayout}
          nameColor={saved.cardNameColor}
          nameSize={Number(cardNameSize)}
          plate={saved.cardPlate}
          plateFill={saved.cardPlateFill}
          plateBorder={saved.cardPlateBorder}
          plateBorderWidth={Number(cardPlateBorderWidth)}
          platePadding={Number(cardPlatePadding)}
          plateMaxWidth={Number(cardPlateMaxWidth)}
          plateOpacity={Number(cardPlateOpacity) / 100}
          plateRadius={Number(cardPlateRadius)}
          widthMode={saved.cardWidthMode}
          outline={saved.cardOutline}
          outlineColor={saved.cardOutlineColor}
          outlineWidth={Number(cardOutlineWidth)}
          inset={saved.cardInset}
          insetColor={saved.cardInsetColor}
          insetWidth={Number(cardInsetWidth)}
          shadow={saved.cardShadow}
          shadowColor={saved.cardShadowColor}
          shadowOffset={Number(cardShadowOffset)}
          badge={saved.cardBadge}
          badgeColor={saved.cardBadgeTest}
          badgeSize={Number(cardBadgeSize)}
          badgeTextColor={saved.cardBadgeColor}
          progress={saved.cardProgress}
          progressFill={saved.cardProgressFill}
          progressTrack={saved.cardProgressTrack}
          progressHeight={Number(cardProgressHeight)}
          lineHeight={Number(cardLineHeight)}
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
