import { useEffect, useState } from "react";
import { api } from "../api";
import { SliderField } from "./SliderField";

/**
 * How loud a shoutout clip plays. The same control sits in the Overlay → Audio
 * mixer and in the Bot library's Shoutout section; both read the one saved
 * volume from `shoutoutClipState()` and both write through `saveShoutoutVolume`.
 * The normalize switch beside it stays with each host section, not here.
 */
export function ShoutoutVolumeControl({
  label,
  testId,
  disabled,
}: {
  label: string;
  testId: string;
  disabled?: boolean;
}) {
  const [level, setLevel] = useState(100);

  useEffect(() => {
    void api()?.shoutoutClipState?.().then((state) => {
      setLevel(Math.round(state.volume * 100));
    }).catch(() => undefined);
  }, []);

  return (
    <SliderField label={`${label} ${level}`} min={0} max={100} testId={testId} value={String(level)} disabled={disabled} showValue={false} onDraft={(next) => setLevel(Number(next))} onCommit={(next) => {
      setLevel(next);
      void api()?.saveShoutoutVolume(next / 100);
    }} commitOnBlur />
  );
}
