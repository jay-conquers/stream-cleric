import { useEffect, useState } from "react";
import {
  SPEECH_DOUBLE_PLAY_NOTE,
  SPEECH_VIRTUAL_SINK_NOTE,
  speechRoutingView,
  type OutputDeviceList,
} from "../../shared/audio-output";
import { listOutputDevices } from "../output-devices";

/**
 * Display-only read of where Speech will play. The overlay browser source is
 * the primary path; a local output device is an extra copy. This component
 * names the effective device and the two traps (double playback, capture
 * sinks) without touching routing itself.
 */
export function SpeechOutputRouting({ deviceId }: { deviceId: string }) {
  const [list, setList] = useState<OutputDeviceList | null>(null);

  useEffect(() => {
    let stopped = false;
    const refresh = (): void => {
      void listOutputDevices().then((next) => {
        if (!stopped) setList(next);
      });
    };
    refresh();
    const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
    if (!media?.addEventListener) return () => {
      stopped = true;
    };
    media.addEventListener("devicechange", refresh);
    return () => {
      stopped = true;
      media.removeEventListener("devicechange", refresh);
    };
  }, []);

  const routing = speechRoutingView(deviceId, list);
  return (
    <div data-testid="speech-output-routing">
      <p className="count" data-testid="speech-effective-output">
        {list === null ? "Checking the output device…" : `Plays on: ${routing.effectiveLabel}.`}
      </p>
      {routing.doublePlay ? (
        <p className="form-note" data-testid="speech-double-play">
          {SPEECH_DOUBLE_PLAY_NOTE}
        </p>
      ) : null}
      {routing.virtual ? (
        <p className="form-note" data-testid="speech-virtual-output">
          {SPEECH_VIRTUAL_SINK_NOTE}
        </p>
      ) : null}
    </div>
  );
}
