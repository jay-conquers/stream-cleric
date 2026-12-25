import { useEffect, useState } from "react";
import { api } from "../api";
import { AlertVolumeControl } from "./AlertVolumeControl";
import { CheckRow } from "./CheckRow";
import { SliderField } from "./SliderField";

/**
 * One place for the four levels. Each slider still writes the setting it always wrote.
 * Chat beep is the message chime. Alerts cover redeems and actions. Speech is the overlay voice.
 * Sound timers are the live timers.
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
        title="How loud speech is on the overlay. Gain on the Speech page is added on top. A chosen output device plays at full level and ignores this slider."
        disabled={!speechReady}
        onCommit={(next) => {
          setSpeech(next);
          void api()?.saveTtsSettings({ volume: next });
        }}
      />
      <p className="form-note">How loud speech is on the overlay.</p>
      <MixerSlider
        label="Sound timers"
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
        title="Each clip is held at one loudness, then this slider sets the level. The official Twitch player can't use this."
        onChange={(on) => {
          setNormalize(on);
          void api()?.saveShoutoutClips({ normalizeLoudness: on });
        }}
      >
        Level clip loudness
      </CheckRow>
      <p className="form-note">Each clip is held at one loudness.</p>
    </div>
  );
}

function MixerSlider({
  label,
  testId,
  value,
  title,
  disabled,
  onCommit,
}: {
  label: string;
  testId: string;
  value: number;
  title?: string;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [level, setLevel] = useState(value);
  useEffect(() => setLevel(value), [value]);
  return (
    <SliderField label={`${label} ${level}`} min={0} max={100} testId={testId} title={title} value={String(level)} disabled={disabled} showValue={false} onDraft={(next) => setLevel(Number(next))} onCommit={onCommit} commitOnBlur />
  );
}
