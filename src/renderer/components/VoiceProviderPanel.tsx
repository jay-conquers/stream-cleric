import type { ReactNode } from "react";
import { api } from "../api";
import { CheckRow } from "./CheckRow";
import { PathField } from "./SpeechCardSettings";
import { SliderField } from "./SliderField";
import { XAI_CHAT_COMPLETIONS, type AskAnswerer, type AskPreset, type AskProfile } from "../../shared/ask-ai";
import { ASK_AGENT_LAPSE_NOTE, ASK_AGENT_LATENCY_NOTE } from "../../shared/ask-desk";
import type { BuiltinTtsSettings } from "../../shared/tts-builtin";
import type { TtsPanel } from "../../shared/tts";

/**
 * The one provider panel of the Voice area. Each tab has a scope, and a scope
 * is the provider that tab talks to and the fields that provider needs:
 *
 * - `speech`: the speech engine. Built-in speech runs Piper, the system voice,
 *   or espeak-ng over a voice file, a speaker, and the voice's scales. The
 *   other mode is an external speech service at an address.
 * - `ask`: who answers a question and where the answer comes from. Stream Cleric
 *   asks a model (xAI, or an OpenAI-compatible provider), the streamer's agent
 *   or an assistant answers over MCP, or a website answers over a signed
 *   webhook. The agent choice carries its latency warning here, where it is
 *   made.
 *
 * The two scopes share the box each field sits in, written once here: a
 * labelled choice, a text box, a number, an optional number, and a switch.
 * What a field writes stays the host's. Speech drafts its fields into the Voice
 * form and saves them with Save voice, or on the spot for the engine, as before.
 * The Ask sheet drafts its fields into the command it is editing and saves them
 * with Done. Neither save flow changes.
 */
export type VoiceProviderPanelProps = SpeechBuiltinProps | SpeechExternalProps | AskScopeProps;

export function VoiceProviderPanel(props: VoiceProviderPanelProps) {
  if (props.scope === "speech") return props.mode === "builtin" ? <BuiltinSpeech {...props} /> : <ExternalSpeech {...props} />;
  return <AskScope {...props} />;
}

/** The builtin fields the Voice form keeps as a draft until Save voice. */
export interface SpeechVoiceDraft {
  piperBin: string;
  modelPath: string;
  speakerName: string;
  lengthScale: string;
  noiseScale: string;
  noiseW: string;
  sentenceSilence: string;
  gainDb: string;
}

export type SpeechVoiceDraftKey = keyof SpeechVoiceDraft;

interface SpeechScopeBase {
  scope: "speech";
  busy: boolean;
  run: (work: () => Promise<TtsPanel>) => Promise<void>;
}

interface SpeechBuiltinProps extends SpeechScopeBase {
  mode: "builtin";
  saved: BuiltinTtsSettings;
  library: TtsPanel["library"];
  /** The speakers of the chosen voice file. */
  speakers: readonly string[];
  draft: SpeechVoiceDraft;
  /** Notes a field as edited and shows the new value. The form saves it later. */
  onDraft: (key: SpeechVoiceDraftKey, value: string) => void;
  /** Saves one field on the spot. */
  commit: (patch: Partial<BuiltinTtsSettings>, key: string) => void;
}

interface SpeechExternalProps extends SpeechScopeBase {
  mode: "external";
  /** The service address as it is being typed. */
  baseUrl: string;
  onBaseUrl: (value: string) => void;
}

interface AskScopeProps {
  scope: "ask";
  /** The command being edited. */
  profile: AskProfile;
  /** Whether a webhook secret is saved for that command. Undefined until the saved list is loaded. */
  hookSaved: boolean | undefined;
  hookSecret: string;
  onProfile: (partial: Partial<AskProfile>) => void;
  onHookSecret: (value: string) => void;
}

function ExternalSpeech({ run, baseUrl, onBaseUrl }: SpeechExternalProps) {
  return (
    <form
      className="tts-address"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => api()!.saveTtsSettings({ baseUrl }));
      }}
    >
      <label>
        Service address
        <input id="tts-base" value={baseUrl} onChange={(event) => onBaseUrl(event.target.value)} spellCheck={false} />
      </label>
      <button type="submit" className="ghost">
        Save address
      </button>
    </form>
  );
}

function BuiltinSpeech({ busy, run, saved, library, speakers, draft, onDraft, commit }: SpeechBuiltinProps) {
  const working = library.phase === "downloading" || library.phase === "checking" || library.phase === "extracting";
  // A voice file with speakers to pick from is a choice. Without one, the speaker is a name typed in.
  const speakerOptions = speakers.length > 0
    ? [{ value: "", label: "Default speaker" }, ...speakers.map((name) => ({ value: name, label: name }))]
    : [];
  const slider = (key: SpeechVoiceDraftKey) => (next: string) => onDraft(key, next);
  return (
    <details className="more-disclosure" id="tts-sec-voice" data-testid="tts-sec-voice">
      <summary>Voice</summary>
      {working ? (
        <p className="form-note">{library.message}{library.total > 0 ? ` ${Math.min(100, Math.round((library.received / library.total) * 100))}%` : ""}</p>
      ) : null}
      {library.phase === "error" ? (
        <div className="banner">
          <p>{library.message}</p>
          <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsLibrary("install-piper"))}>Try again</button>
        </div>
      ) : null}
      <details id="tts-base-voice">
        <summary>Use a voice file…</summary>
        <p className="form-note">Built-in speech downloads Piper the first time it is turned on, then a voice from the list. The speaker name is a name from speaker_id_map.</p>
        {library.phase === "ready" && saved.piperBin ? <p className="form-note">{library.message || "Piper is ready."}</p> : null}
        <PathField label="Piper program" value={draft.piperBin} onChange={(value) => onDraft("piperBin", value)} kind="piper" />
        <PathField label="Voice file" value={draft.modelPath} onChange={(value) => onDraft("modelPath", value)} kind="voice" />
      </details>
      <ProviderSelect
        label="Speaker"
        value={draft.speakerName}
        onChange={(value) => onDraft("speakerName", value)}
        options={speakerOptions}
        placeholder="Speaker name"
      />
      <div className="custom-offset">
        <SliderField label="Speed" min={0.5} max={2} step={0.05} value={draft.lengthScale} onDraft={slider("lengthScale")} />
        <details className="more-disclosure voice-more"><summary>More voice</summary>
          <SliderField label="Variation" min={0} max={1} step={0.05} value={draft.noiseScale} valueClassName="voice-value" onDraft={slider("noiseScale")} />
          <SliderField label="Noise" min={0} max={1} step={0.05} value={draft.noiseW} valueClassName="voice-value" onDraft={slider("noiseW")} />
          <SliderField label="Pause between sentences" min={0} max={2} step={0.05} value={draft.sentenceSilence} valueClassName="voice-value" onDraft={slider("sentenceSilence")} />
          <SliderField label="Loudness" min={-20} max={20} step={1} value={draft.gainDb} valueClassName="voice-value" onDraft={slider("gainDb")} onCommit={(value) => commit({ gainDb: value }, "gainDb")} />
        </details>
      </div>
      <button
        type="button"
        className="ghost"
        disabled={busy}
        onClick={() => void run(() => api()!.ttsLibrary("reset-scales"))}
      >
        Reset to voice defaults
      </button>
      <ProviderSelect
        label="Engine"
        value={saved.engine}
        onChange={(engine) => void run(() => api()!.saveTtsSettings({ engine: engine === "system" || engine === "espeak" ? engine : "piper" }))}
        options={[
          { value: "piper", label: "Piper" },
          { value: "system", label: "System voice" },
          { value: "espeak", label: "espeak-ng" },
        ]}
      />
    </details>
  );
}

function AskScope({ profile, hookSaved, hookSecret, onProfile, onHookSecret }: AskScopeProps) {
  const webhook = profile.answerer === "webhook";
  const agent = profile.answerer === "agent";
  return (
    <>
      <details className="more-disclosure" data-testid="ask-sec-who-answers">
        <summary>Who answers</summary>
        <ProviderSelect
          label="Answerer"
          testId="ask-answerer"
          value={profile.answerer}
          onChange={(value) => {
            const answerer = value as AskAnswerer;
            onProfile(answerer === "webhook" ? { answerer, webhookWait: true } : { answerer });
          }}
          options={[
            { value: "builtin", label: "Stream Cleric asks the AI" },
            { value: "agent", label: "My agent answers" },
            { value: "mcp", label: "An assistant answers" },
            { value: "webhook", label: "My website answers" },
          ]}
        />
        <p className="count">An assistant answers with ask_reply. A website that waits must return {"{ \"answer\": \"...\" }"}.</p>
        {agent ? (
          <>
            <p className="form-note" data-testid="ask-agent-latency-note">{ASK_AGENT_LATENCY_NOTE}</p>
            <p className="count" data-testid="ask-agent-lapse-note">{ASK_AGENT_LAPSE_NOTE}</p>
          </>
        ) : null}
        {webhook ? (
          <>
            <ProviderText label="Webhook URL" testId="ask-webhook-url" value={profile.webhookUrl} onChange={(webhookUrl) => onProfile({ webhookUrl })} />
            <ProviderSwitch checked={profile.webhookWait} onChange={(webhookWait) => onProfile({ webhookWait })}>Wait for the answer</ProviderSwitch>
            <p className="count">The body is signed. Ordinary action webhooks stay a five-second call and drop the body.</p>
            <p data-testid="ask-hook-status">{hookSaved ? "A webhook secret is saved." : "No webhook secret yet."}</p>
            <ProviderText label="Webhook secret" testId="ask-hook" secret value={hookSecret} onChange={onHookSecret} />
          </>
        ) : null}
      </details>

      <details className="more-disclosure" data-testid="ask-sec-provider">
        <summary>Provider</summary>
        <ProviderSelect
          label="Preset"
          testId="ask-preset"
          value={profile.preset}
          onChange={(value) => {
            const preset = value as AskPreset;
            onProfile(preset === "xai" ? { preset, baseUrl: XAI_CHAT_COMPLETIONS, useMaxCompletionTokens: true } : { preset });
          }}
          options={[
            { value: "xai", label: "xAI" },
            { value: "custom", label: "Custom OpenAI-compatible" },
          ]}
        />
        <ProviderText
          label="Base URL"
          testId="ask-base-url"
          value={profile.preset === "xai" ? XAI_CHAT_COMPLETIONS : profile.baseUrl}
          readOnly={profile.preset === "xai"}
          onChange={(baseUrl) => onProfile({ baseUrl })}
        />
        <ProviderText label="Model" testId="ask-model" value={profile.model} onChange={(model) => onProfile({ model })} />
        <ProviderOptionalNumber
          label="Temperature"
          hint="Blank leaves the provider default. A character can override it."
          value={profile.temperature}
          onChange={(temperature) => onProfile({ temperature })}
        />
        <ProviderText label="Reasoning effort" value={profile.reasoningEffort} placeholder="Blank leaves it off" onChange={(reasoningEffort) => onProfile({ reasoningEffort })} />
        <ProviderNumber label="Max output tokens" value={profile.maxOutputTokens} onChange={(maxOutputTokens) => onProfile({ maxOutputTokens })} />
        {profile.preset === "custom" ? (
          <ProviderSwitch checked={profile.useMaxCompletionTokens} onChange={(useMaxCompletionTokens) => onProfile({ useMaxCompletionTokens })}>Send max_completion_tokens</ProviderSwitch>
        ) : null}
        <ProviderNumber label="Timeout (seconds)" value={Math.round(profile.timeoutMs / 1000)} onChange={(seconds) => onProfile({ timeoutMs: seconds * 1000 })} />
        <ProviderNumber label="Retries" value={profile.retries} onChange={(retries) => onProfile({ retries })} />
      </details>
    </>
  );
}

/** A labelled choice. An empty option list is a text box with that placeholder instead. */
function ProviderSelect({
  label,
  testId,
  value,
  options,
  placeholder,
  onChange,
}: {
  label: string;
  testId?: string;
  value: string;
  options: readonly { value: string; label: string }[];
  /** Shown when there are no options to pick from, which makes this a text box. */
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      {options.length === 0 && placeholder !== undefined ? (
        <input value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <select data-testid={testId} value={value} onChange={(event) => onChange(event.target.value)}>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      )}
    </label>
  );
}

/** A labelled text box. `secret` hides what is typed, the way a key or a webhook secret is typed. */
function ProviderText({
  label,
  help,
  testId,
  value,
  placeholder,
  readOnly = false,
  secret = false,
  onChange,
}: {
  label: string;
  help?: string;
  testId?: string;
  value: string;
  placeholder?: string;
  readOnly?: boolean;
  secret?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      {help ? <span className="field-help">{help}</span> : null}
      <input
        type={secret ? "password" : undefined}
        data-testid={testId}
        autoComplete={secret ? "off" : undefined}
        value={value}
        placeholder={placeholder}
        readOnly={readOnly}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** A labelled whole number. A value that is not a number shows as 0 and changes nothing. */
function ProviderNumber({ label, testId, value, disabled, onChange }: { label: string; testId?: string; value: number; disabled?: boolean; onChange: (value: number) => void }) {
  return (
    <label>
      {label}
      <input
        type="number"
        data-testid={testId}
        disabled={disabled}
        value={Number.isFinite(value) ? value : 0}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(next);
        }}
      />
    </label>
  );
}

/** A labelled number that may be left blank. Blank is "use the default", which the host keeps as null. */
function ProviderOptionalNumber({ label, hint, value, onChange }: { label: string; hint?: string; value: number | null; onChange: (value: number | null) => void }) {
  return (
    <label>
      {label}
      {hint ? <span className="field-help">{hint}</span> : null}
      <input
        value={value === null ? "" : String(value)}
        onChange={(event) => {
          const text = event.target.value.trim();
          if (!text) {
            onChange(null);
            return;
          }
          const next = Number(text);
          if (Number.isFinite(next)) onChange(next);
        }}
      />
    </label>
  );
}

/** A labelled on/off switch. The label is the switch's own text. */
function ProviderSwitch({ testId, checked, onChange, children }: { testId?: string; checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <CheckRow testId={testId} checked={checked} onChange={onChange}>
      {children}
    </CheckRow>
  );
}
