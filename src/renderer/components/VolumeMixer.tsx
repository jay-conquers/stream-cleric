import { useEffect, useState } from "react";
import { api } from "../api";
import { AlertVolumeControl } from "./AlertVolumeControl";
import { CheckRow } from "./CheckRow";

/**
 * One place for the four levels. Each slider still writes the setting it always wrote.
 * Chat beep is the message chime. Alerts cover redeems and actions. Speech is the overlay voice.
 * Background sounds are the live timers.
 */
export function VolumeMixer({
  chatVolume,
  alertVolume,
  onChatVolume,
}: {
  chatVolume: number;
  alertVolume: number;
  onChatVolume: (volume: number) => void;
}) {
  const [speech, setSpeech] = useState(100);
  const [sounds, setSounds] = useState(100);
  const [clips, setClips] = useState(100);
  const [normalize, setNormalize] = useState(true);
  const [speechReady, setSpeechReady] = useState(false);

  useEffect(() => {
    void api()?.ttsState().then((panel) => {
      setSpeech(Math.round(panel.builtin.volume));
      setSpeechReady(true);
    }).catch(() => undefined);
    void api()?.soundTimersState?.().then((state) => {
      if (state) setSounds(Math.round(state.volume * 100));
    }).catch(() => undefined);
    void api()?.shoutoutClipState?.().then((state) => {
      setClips(Math.round(state.volume * 100));
      setNormalize(state.normalizeLoudness !== false);
    }).catch(() => undefined);
  }, []);

  return (
    <div className="volume-mixer" data-testid="volume-mixer">
      <h3>Volumes</h3>
      <MixerSlider
        label="Chat beep"
        testId="mixer-chat"
        value={Math.round(chatVolume * 100)}
        onCommit={(next) => onChatVolume(next / 100)}
      />
      <AlertVolumeControl volume={alertVolume} />
      <MixerSlider
        label="Speech"
        testId="mixer-speech"
        value={speech}
        disabled={!speechReady}
        onCommit={(next) => {
          setSpeech(next);
          void api()?.saveTtsSettings({ volume: next });
        }}
      />
      <p className="form-note">This is how loud built-in speech is on the overlay. Gain on the Speech page is added on top, then the page clamps the level. Leave the speech output device empty to play only through the overlay. A chosen device also plays that line at full level and does not use this slider. OBS keeps the one source's fader.</p>
      <MixerSlider
        label="Background sounds"
        testId="mixer-sounds"
        value={sounds}
        onCommit={(next) => {
          setSounds(next);
          void api()?.saveSoundTimerAudio({ volume: next / 100 });
        }}
      />
      <MixerSlider
        label="Shoutout clips"
        testId="mixer-shoutouts"
        value={clips}
        onCommit={(next) => {
          setClips(next);
          void api()?.saveShoutoutVolume(next / 100);
        }}
      />
      <CheckRow
        id="mixer-shoutout-normalize"
        checked={normalize}
        onChange={(on) => {
          setNormalize(on);
          void api()?.saveShoutoutClips({ normalizeLoudness: on });
        }}
      >
        Level clip loudness
      </CheckRow>
      <p className="form-note">On by default for clean video. Each clip is measured once and held at one loudness for the whole clip, then this slider sets how loud that is. If leveling cannot run, the clip plays at the slider. The official Twitch player can't use either.</p>
    </div>
  );
}

function MixerSlider({
  label,
  testId,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  testId: string;
  value: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [level, setLevel] = useState(value);
  useEffect(() => setLevel(value), [value]);
  return (
    <label>
      {label} {level}
      <input
        type="range"
        min={0}
        max={100}
        data-testid={testId}
        value={level}
        disabled={disabled}
        onChange={(event) => setLevel(Number(event.target.value))}
        onPointerUp={(event) => onCommit(Number(event.currentTarget.value))}
        onKeyUp={(event) => onCommit(Number(event.currentTarget.value))}
        onBlur={(event) => onCommit(Number(event.currentTarget.value))}
      />
    </label>
  );
}
