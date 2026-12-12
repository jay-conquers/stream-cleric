import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { OverlayLayoutScreen } from "../../shared/overlay-layout";
import { defaultShoutoutClips, type ShoutoutClipSettings } from "../../shared/shoutout-play";
import {
  classicShoutoutBox,
  clampClipBox,
  DEFAULT_OVERLAY_HEIGHT,
  DEFAULT_OVERLAY_WIDTH,
  presetShoutoutBox,
  sameClipBox,
  type ClipBox,
  type ClipPlacementPreset,
} from "../../shared/shoutout-box";

/**
 * Shoutout clip size and position.
 * With the layout editor on, this writes the Shoutout widget transform.
 * With it off, this writes the saved placement on the shoutout clip settings.
 */
interface ClipCanvas {
  width: number;
  height: number;
  name: string;
  layoutOn: boolean;
  widgetId: string;
  rotation: number;
  widgetBox: ClipBox | null;
}

const EMPTY_CANVAS: ClipCanvas = {
  width: DEFAULT_OVERLAY_WIDTH,
  height: DEFAULT_OVERLAY_HEIGHT,
  name: "",
  layoutOn: false,
  widgetId: "",
  rotation: 0,
  widgetBox: null,
};

function canvasFrom(screen: OverlayLayoutScreen): ClipCanvas {
  const layout = screen.active ? screen.layout : null;
  const widget = layout?.widgets.find((item) => item.type === "builtin.shoutout");
  return {
    width: layout?.width ?? DEFAULT_OVERLAY_WIDTH,
    height: layout?.height ?? DEFAULT_OVERLAY_HEIGHT,
    name: layout?.name ?? "",
    layoutOn: Boolean(screen.active && layout),
    widgetId: widget?.id ?? "",
    rotation: widget?.transform.rotation ?? 0,
    widgetBox: widget
      ? { x: widget.transform.x, y: widget.transform.y, width: widget.transform.width, height: widget.transform.height }
      : null,
  };
}

export function ShoutoutPlacement({ busy = false }: { busy?: boolean }) {
  const [clips, setClips] = useState<ShoutoutClipSettings>(defaultShoutoutClips());
  const [canvas, setCanvas] = useState<ClipCanvas>(EMPTY_CANVAS);
  const [status, setStatus] = useState("");
  const [moving, setMoving] = useState(false);
  const [draft, setDraft] = useState<{ key: string; text: { x: string; y: string; width: string; height: string } } | null>(null);

  const activeBox: ClipBox = canvas.widgetBox
    ?? (clips.placement.kind === "box" ? clips.placement : classicShoutoutBox(canvas));
  const fallback = !canvas.widgetBox && clips.placement.kind !== "box";
  const boxKey = `${activeBox.x}:${activeBox.y}:${activeBox.width}:${activeBox.height}`;
  const boxText = draft?.key === boxKey
    ? draft.text
    : { x: String(activeBox.x), y: String(activeBox.y), width: String(activeBox.width), height: String(activeBox.height) };
  const boxRef = useRef<{ key: string; text: { x: string; y: string; width: string; height: string } } | null>(null);

  useEffect(() => {
    void api()?.shoutoutClipState?.().then((state) => {
      setClips(state);
    }).catch(() => undefined);
    void api()?.overlayLayoutScreen?.().then((screen) => setCanvas(canvasFrom(screen))).catch(() => undefined);
  }, []);

  function showNumbers(box: ClipBox): void {
    const text = { x: String(box.x), y: String(box.y), width: String(box.width), height: String(box.height) };
    const key = `${box.x}:${box.y}:${box.width}:${box.height}`;
    boxRef.current = { key, text };
    setDraft({ key, text });
  }

  async function commitBox(box: ClipBox, asDefault: boolean): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setStatus("");
    setMoving(true);
    try {
      if (!canvas.layoutOn) {
        setClips(await bridge.saveShoutoutClips(asDefault ? { placement: { kind: "default" } } : { placement: { kind: "box", ...box } }));
        return;
      }
      if (asDefault && !canvas.widgetId && clips.placement.kind === "default") return;
      let id = canvas.widgetId;
      let added = false;
      if (!id) {
        const addedScreen = await bridge.addOverlayWidget("builtin.shoutout");
        added = true;
        id = addedScreen.layout?.widgets.find((item) => item.type === "builtin.shoutout")?.id ?? "";
        if (!id) throw new Error("Could not add the shoutout clip.");
      }
      try {
        setCanvas(canvasFrom(await bridge.commitOverlayWidget(id, { ...box, rotation: canvas.rotation })));
      } catch (err) {
        if (added) {
          const removed = await bridge.removeOverlayWidget(id).catch(() => null);
          if (removed) setCanvas(canvasFrom(removed));
        }
        throw err;
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Could not move the shoutout clip.");
    } finally {
      setMoving(false);
    }
  }

  function commitNumbers(): void {
    const raw = boxRef.current?.key === boxKey ? boxRef.current.text : boxText;
    const parsed = { x: Number(raw.x), y: Number(raw.y), width: Number(raw.width), height: Number(raw.height) };
    if (!Object.values(parsed).every((value) => Number.isFinite(value))) {
      showNumbers(activeBox);
      return;
    }
    const box = clampClipBox(parsed, canvas);
    if (sameClipBox(box, activeBox)) {
      showNumbers(box);
      return;
    }
    void commitBox(box, false);
  }

  const selected: ClipPlacementPreset | "" = fallback
    ? "default"
    : sameClipBox(activeBox, classicShoutoutBox(canvas))
      ? "default"
      : sameClipBox(activeBox, presetShoutoutBox("large", canvas))
        ? "large"
        : sameClipBox(activeBox, presetShoutoutBox("corner", canvas))
          ? "corner"
          : sameClipBox(activeBox, presetShoutoutBox("full", canvas))
            ? "full"
            : "";
  const placeBusy = busy || moving;

  return (
    <div data-testid="shoutout-placement-editor">
      <p><strong>Clip size and position</strong></p>
      <div className="shoutout-presets" data-testid="shoutout-placement">
        {([
          ["default", "Default spot"],
          ["large", "Large centered"],
          ["corner", "Corner"],
          ["full", "Full screen"],
        ] as const).map(([preset, label]) => (
          <button
            key={preset}
            type="button"
            className={selected === preset ? "primary" : "ghost"}
            data-testid={`shoutout-place-${preset}`}
            aria-pressed={selected === preset}
            disabled={placeBusy}
            onClick={() => {
              if (preset === "default") void commitBox(classicShoutoutBox(canvas), true);
              else void commitBox(presetShoutoutBox(preset, canvas), false);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="shoutout-box">
        {([
          ["x", "X"],
          ["y", "Y"],
          ["width", "Width"],
          ["height", "Height"],
        ] as const).map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              data-testid={`shoutout-${key}`}
              data-shoutout-box="1"
              inputMode="numeric"
              value={boxText[key]}
              disabled={placeBusy}
              onChange={(event) => {
                const text = { ...(boxRef.current?.key === boxKey ? boxRef.current.text : boxText), [key]: event.target.value };
                boxRef.current = { key: boxKey, text };
                setDraft({ key: boxKey, text });
              }}
              onBlur={commitNumbers}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </label>
        ))}
      </div>
      <p className="form-note">
        {canvas.layoutOn
          ? `Pixels on ${canvas.name || "this layout"}, ${canvas.width}×${canvas.height}. Drag Shoutout clip on the canvas to move it. Each OBS scene can use its own layout, and each layout keeps its own spot. Default spot stays the top center until you pick a spot.`
          : "Pixels on the 1920×1080 overlay page. Default spot is the small player at the top center. Turn on the layout editor, then drag Shoutout clip, to give each OBS scene its own spot."}
      </p>
      {status ? <p className="form-note" data-testid="shoutout-status">{status}</p> : null}
    </div>
  );
}
