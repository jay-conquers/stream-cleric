import { useEffect, useRef, useState } from "react";
import { allows, api } from "../api";
import { CheckRow } from "./CheckRow";
import {
  SAMPLE_PERSONA,
  XAI_CHAT_COMPLETIONS,
  type AskAnswerer,
  type AskAudience,
  type AskNameRow,
  type AskOutput,
  type AskPlatform,
  type AskPreset,
  type AskProfile,
  type AskRegular,
  type AskVariable,
} from "../../shared/ask-ai";
import { LIVE_VALUE_KEYS, type LiveValueKey } from "../../shared/live-snapshot";
import type { AskImportView, AskProfileView, AskScreen } from "../../shared/ask-desk";

const EMPTY: AskScreen = { profiles: [], voices: [], message: "" };

/**
 * Ask is configured here. The API key is typed once and is not shown again.
 * The import preview names hooks to turn off and never includes the old key.
 */
export function AskView() {
  const [screen, setScreen] = useState<AskScreen>(EMPTY);
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<AskProfile | null>(null);
  const [key, setKey] = useState("");
  const [hookSecret, setHookSecret] = useState("");
  const [question, setQuestion] = useState("");
  const [imported, setImported] = useState<AskImportView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const configFile = useRef("");
  const personaFile = useRef("");

  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let gone = false;
    void bridge.askScreen().then((next) => {
      if (gone) return;
      setScreen(next);
      const first = next.profiles[0];
      if (first) {
        setSelected(first.profile.id);
        setDraft(first.profile);
      }
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);

  const view = screen.profiles.find((item) => item.profile.id === selected) ?? null;

  async function run(task: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ask could not save that.");
    } finally {
      setBusy(false);
    }
  }

  function choose(id: string, source: AskScreen = screen): void {
    const next = source.profiles.find((item) => item.profile.id === id);
    setSelected(id);
    setDraft(next ? next.profile : null);
    setKey("");
    setHookSecret("");
  }

  function patch(partial: Partial<AskProfile>): void {
    setDraft((current) => (current ? { ...current, ...partial } : current));
  }

  return (
    <section className="settings ask-page" data-testid="ask-page">
      <h2>Ask</h2>
      <p className="count">
        A command can be answered out loud, in chat, or both.
      </p>
      {screen.message && <p className="banner">{screen.message}</p>}
      {error && <p className="banner">{error}</p>}
      <div className="row">
        <button type="button" className="ghost" data-testid="ask-create" disabled={busy} onClick={() => {
          void run(async () => {
            const bridge = api();
            if (!bridge) return;
            const next = await bridge.askCreate();
            setScreen(next);
            const created = next.profiles.at(-1);
            if (created) choose(created.profile.id, next);
          });
        }}>
          New profile
        </button>
        {screen.profiles.length > 0 && (
          <label>
            Profile
            <select value={selected} onChange={(event) => choose(event.target.value)}>
              {screen.profiles.map((item) => (
                <option key={item.profile.id} value={item.profile.id}>{item.profile.command}</option>
              ))}
            </select>
          </label>
        )}
        {draft && (
          <button type="button" className="ghost" disabled={busy} onClick={() => {
            void run(async () => {
              const bridge = api();
              if (!bridge) return;
              const next = await bridge.askDelete(draft.id);
              setScreen(next);
              const first = next.profiles[0];
              if (first) choose(first.profile.id, next);
              else {
                setSelected("");
                setDraft(null);
              }
            });
          }}>
            Delete
          </button>
        )}
      </div>

      {!draft && <p>No Ask profile yet.</p>}

      {draft && view && (
        <form onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const bridge = api();
            if (!bridge) return;
            const next = await bridge.askSave(draft);
            setScreen(next);
            const saved = next.profiles.find((item) => item.profile.id === draft.id) ?? next.profiles[0];
            if (saved) choose(saved.profile.id, next);
          });
        }}>
          <CheckRow id="ask-enabled" checked={draft.enabled} disabled={busy} onChange={(checked) => patch({ enabled: checked })}>
            Enabled
          </CheckRow>
          <label>
            Command
            <input data-testid="ask-command" value={draft.command} onChange={(event) => patch({ command: event.target.value.replace(/^!+/, "") })} />
          </label>
          <fieldset>
            <legend>Platforms</legend>
            {(["twitch", "youtube", "kick"] as const).map((platform) => (
              <CheckRow
                key={platform}
                checked={draft.platforms.includes(platform)}
                onChange={(checked) => patch({ platforms: togglePlatform(draft.platforms, platform, checked) })}
              >
                {platform === "twitch" ? "Twitch" : platform === "youtube" ? "YouTube" : "Kick"}
              </CheckRow>
            ))}
          </fieldset>
          <label>
            Who can ask
            <select value={draft.audience} onChange={(event) => patch({ audience: event.target.value as AskAudience })}>
              <option value="everyone">Everyone</option>
              <option value="subs">Subscribers</option>
              <option value="mods">Moderators</option>
            </select>
          </label>
          <label>
            Say it
            <select data-testid="ask-output" value={draft.output} onChange={(event) => patch({ output: event.target.value as AskOutput })}>
              <option value="audio">Out loud</option>
              <option value="chat">In chat</option>
              <option value="both">Both</option>
            </select>
          </label>
          <label>
            Intro
            <input value={draft.introTemplate} onChange={(event) => patch({ introTemplate: event.target.value })} />
          </label>
          <label>
            Chat line
            <input value={draft.chatTemplate} placeholder="Blank posts the answer" onChange={(event) => patch({ chatTemplate: event.target.value })} />
          </label>
          <CheckRow checked={draft.cardShowAnswer} onChange={(checked) => patch({ cardShowAnswer: checked })}>
            Show the answer on the card
          </CheckRow>
          <NumberInput label="Card X" value={draft.cardX} onChange={(cardX) => patch({ cardX })} />
          <NumberInput label="Card Y" value={draft.cardY} onChange={(cardY) => patch({ cardY })} />
          <OptionalNumber label="Volume" hint="Blank uses the speech volume." value={draft.volume} onChange={(volume) => patch({ volume })} />
          <OptionalNumber label="Loudness" hint="Blank uses the speech voice." value={draft.gainDb} onChange={(gainDb) => patch({ gainDb })} />
          <label>
            Voice
            <select value={draft.piperVoice} onChange={(event) => patch({ piperVoice: event.target.value })}>
              <option value="">Current speech voice</option>
              {voiceOptions(screen.voices, draft.piperVoice).map((voice) => (
                <option key={voice} value={voice}>{voice}</option>
              ))}
            </select>
          </label>
          {view.voiceNote && <p>{view.voiceNote}</p>}
          <label>
            Persona
            <textarea data-testid="ask-persona" rows={6} value={draft.persona} onChange={(event) => patch({ persona: event.target.value })} />
          </label>
          <p data-testid="ask-spend">{spendLine(view)}</p>
          <details className="more-disclosure">
            <summary>More</summary>
          <h3>Who answers</h3>
          <label>
            Answerer
            <select
              data-testid="ask-answerer"
              value={draft.answerer}
              onChange={(event) => {
                const answerer = event.target.value as AskAnswerer;
                patch(answerer === "webhook" ? { answerer, webhookWait: true } : { answerer });
              }}
            >
              <option value="builtin">Stream Cleric asks the AI</option>
              <option value="mcp">An assistant answers</option>
              <option value="webhook">My website answers</option>
            </select>
          </label>
          <p className="count">An assistant answers with ask_reply. A website that waits must return {"{ \"answer\": \"...\" }"}.</p>
          {draft.answerer === "webhook" && (
            <>
              <label>
                Webhook URL
                <input data-testid="ask-webhook-url" value={draft.webhookUrl} onChange={(event) => patch({ webhookUrl: event.target.value })} />
              </label>
              <CheckRow checked={draft.webhookWait} onChange={(checked) => patch({ webhookWait: checked })}>
                Wait for the answer
              </CheckRow>
              <p className="count">The body is signed. Ordinary action webhooks stay a five-second call and drop the body.</p>
              <p data-testid="ask-hook-status">{view.hookSaved ? "A webhook secret is saved." : "No webhook secret yet."}</p>
              <label>
                Webhook secret
                <input
                  type="password"
                  data-testid="ask-hook"
                  autoComplete="off"
                  value={hookSecret}
                  onChange={(event) => setHookSecret(event.target.value)}
                />
              </label>
              <button type="button" data-testid="ask-hook-save" disabled={busy} onClick={() => {
                const typed = hookSecret;
                setHookSecret("");
                void run(async () => {
                  const bridge = api();
                  if (!bridge) return;
                  setScreen(await bridge.askSetHook(draft.id, typed));
                });
              }}>
                Save webhook secret
              </button>
            </>
          )}

          <h3>Provider</h3>
          <label>
            Preset
            <select value={draft.preset} onChange={(event) => {
              const preset = event.target.value as AskPreset;
              patch(preset === "xai" ? { preset, baseUrl: XAI_CHAT_COMPLETIONS, useMaxCompletionTokens: true } : { preset });
            }}>
              <option value="xai">xAI</option>
              <option value="custom">Custom OpenAI-compatible</option>
            </select>
          </label>
          <label>
            Base URL
            <input
              value={draft.preset === "xai" ? XAI_CHAT_COMPLETIONS : draft.baseUrl}
              readOnly={draft.preset === "xai"}
              onChange={(event) => patch({ baseUrl: event.target.value })}
            />
          </label>
          <label>
            Model
            <input value={draft.model} onChange={(event) => patch({ model: event.target.value })} />
          </label>
          <label>
            Reasoning effort
            <input value={draft.reasoningEffort} placeholder="Blank leaves it off" onChange={(event) => patch({ reasoningEffort: event.target.value })} />
          </label>
          <NumberInput label="Max output tokens" value={draft.maxOutputTokens} onChange={(maxOutputTokens) => patch({ maxOutputTokens })} />
          {draft.preset === "custom" && (
            <CheckRow checked={draft.useMaxCompletionTokens} onChange={(checked) => patch({ useMaxCompletionTokens: checked })}>
              Send max_completion_tokens
            </CheckRow>
          )}
          <NumberInput label="Answer words" value={draft.answerWords} onChange={(answerWords) => patch({ answerWords })} />
          <NumberInput label="Timeout (seconds)" value={Math.round(draft.timeoutMs / 1000)} onChange={(seconds) => patch({ timeoutMs: seconds * 1000 })} />
          <NumberInput label="Retries" value={draft.retries} onChange={(retries) => patch({ retries })} />
          <label>
            Error answer
            <input value={draft.errorAnswer} onChange={(event) => patch({ errorAnswer: event.target.value })} />
          </label>
          <label>
            Blocked answer
            <input value={draft.blockedAnswer} onChange={(event) => patch({ blockedAnswer: event.target.value })} />
          </label>
          <p className="count">The sample is a generic co-host. Turn on the game value if the persona should say what you are playing.</p>

          <h3>Live values</h3>
          <fieldset>
            <legend>Send with the question</legend>
            {LIVE_VALUE_KEYS.map((key) => (
              <CheckRow
                key={key}
                checked={draft.liveContext.includes(key)}
                onChange={(checked) => patch({ liveContext: toggleKey(draft.liveContext, key, checked) })}
              >
                {key}
              </CheckRow>
            ))}
          </fieldset>
          <label>
            Game fallback
            <input value={draft.gameFallback} onChange={(event) => patch({ gameFallback: event.target.value })} />
          </label>
          <NameRows
            rows={draft.gameNames}
            onChange={(gameNames) => patch({ gameNames })}
          />
          <Regulars rows={draft.regulars} onChange={(regulars) => patch({ regulars })} />

          <h3>Variety</h3>
          <NumberInput label="Recent answers to avoid" value={draft.varietyCount} onChange={(varietyCount) => patch({ varietyCount })} />
          <Lines label="Phrases to avoid" value={draft.avoidPhrases} onChange={(avoidPhrases) => patch({ avoidPhrases })} />
          <Variables rows={draft.variables} onChange={(variables) => patch({ variables })} />

          <h3>Filters</h3>
          <Lines label="Pre-filter" value={draft.prefilter} onChange={(prefilter) => patch({ prefilter })} />
          <Lines label="Canned lines" value={draft.cannedLines} onChange={(cannedLines) => patch({ cannedLines })} />
          <Lines label="Blocked words" value={draft.blockedWords} onChange={(blockedWords) => patch({ blockedWords })} />

          <h3>Spend</h3>
          {view.status && <p data-testid="ask-status">{view.status}</p>}
          <OptionalNumber label="Credit (dollars)" value={draft.credit} onChange={(credit) => patch({ credit })} />
          <OptionalNumber label="Warn at (dollars)" value={draft.warnAt} onChange={(warnAt) => patch({ warnAt })} />
          <OptionalNumber label="Price for questions, per million" value={draft.prices.promptPerMillion} onChange={(promptPerMillion) => patch({ prices: { ...draft.prices, promptPerMillion } })} />
          <OptionalNumber label="Price for answers, per million" value={draft.prices.completionPerMillion} onChange={(completionPerMillion) => patch({ prices: { ...draft.prices, completionPerMillion } })} />
          <OptionalNumber label="Price for reasoning, per million" value={draft.prices.reasoningPerMillion} onChange={(reasoningPerMillion) => patch({ prices: { ...draft.prices, reasoningPerMillion } })} />
          <CheckRow checked={draft.stopAtWarn} onChange={(checked) => patch({ stopAtWarn: checked })}>
            Skip questions once the estimate reaches the warning amount
          </CheckRow>

          <h3>Log</h3>
          <CheckRow checked={draft.logEnabled} onChange={(checked) => patch({ logEnabled: checked })}>
            Keep a private daily log
          </CheckRow>
          <CheckRow checked={draft.captureEnabled} onChange={(checked) => patch({ captureEnabled: checked })}>
            Capture chat after each answer
          </CheckRow>
          <NumberInput label="Capture seconds" value={draft.captureSec} onChange={(captureSec) => patch({ captureSec })} />

          <h3>Limits</h3>
          <NumberInput label="Cooldown (seconds)" value={Math.round(draft.cooldownMs / 1000)} onChange={(seconds) => patch({ cooldownMs: seconds * 1000 })} />
          <NumberInput label="Per-person cooldown (seconds)" value={Math.round(draft.userCooldownMs / 1000)} onChange={(seconds) => patch({ userCooldownMs: seconds * 1000 })} />
          <NumberInput label="Waiting answers" value={draft.pendingCap} onChange={(pendingCap) => patch({ pendingCap })} />
          <NumberInput label="Max question length" value={draft.maxQuestionChars} onChange={(maxQuestionChars) => patch({ maxQuestionChars })} />
          </details>

          <button type="submit" data-testid="ask-save" disabled={busy}>Save profile</button>
        </form>
      )}

      {draft && view && (
        <div>
          <h3>API key</h3>
          <p data-testid="ask-key-status">{view.keySaved ? "A key is saved." : "No key yet."}</p>
          <label>
            Key
            <input
              type="password"
              data-testid="ask-key"
              autoComplete="off"
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          <button type="button" data-testid="ask-key-save" disabled={busy} onClick={() => {
            const typed = key;
            setKey("");
            void run(async () => {
              const bridge = api();
              if (!bridge) return;
              setScreen(await bridge.askSetKey(draft.id, typed));
            });
          }}>
            Save key
          </button>
          <h3>Test</h3>
          <p className="count">Test skips the audience check and both cooldowns, and it does not post to chat.</p>
          <label>
            Question
            <input data-testid="ask-test-question" value={question} onChange={(event) => setQuestion(event.target.value)} />
          </label>
          <button type="button" data-testid="ask-test" disabled={busy} onClick={() => {
            void run(async () => {
              const bridge = api();
              if (!bridge) return;
              setScreen(await bridge.askTest(draft.id, question));
            });
          }}>
            Test
          </button>
        </div>
      )}

      <div>
        <h3>Import !askjeeves</h3>
        <p className="count">
          Open the old config once. Accept copies the profile into Ask and leaves the other program alone. Turn off the chat hook it names.
        </p>
        {allows(api()?.capabilities, "filePicker") && (
          <div className="row">
            <button type="button" className="ghost" data-testid="ask-import-persona" disabled={busy} onClick={() => {
              void run(async () => {
                const bridge = api();
                if (!bridge) return;
                const text = await bridge.askPick();
                if (text === null) return;
                personaFile.current = text;
                if (!configFile.current) return;
                setImported(await bridge.askImportPreview(configFile.current, text));
              });
            }}>
              Open persona file
            </button>
            <button type="button" className="ghost" data-testid="ask-import-config" disabled={busy} onClick={() => {
              void run(async () => {
                const bridge = api();
                if (!bridge) return;
                const text = await bridge.askPick();
                if (!text) return;
                configFile.current = text;
                setImported(await bridge.askImportPreview(text, personaFile.current));
              });
            }}>
              Open config file
            </button>
          </div>
        )}
        {imported && (
          <div data-testid="ask-import-preview">
            {imported.found ? <p>Command !{imported.command}</p> : <p>That file has no askjeeves section.</p>}
            {imported.unknownKeys.length > 0 && <p>Unrecognized keys: {imported.unknownKeys.join(", ")}</p>}
            {imported.optInWasOn && <p>The old file had logs or chat capture on. They stay off until you turn them on here.</p>}
            {imported.secretPresent && <p>A key was found. Accept stores it privately.</p>}
            {imported.personaFile && <p>Persona file named in the config: {imported.personaFile}</p>}
            {imported.hooks.map((name) => (
              <p key={name} data-testid="ask-import-hooks">
                Turn off the chat hook "{name}" for !{imported.hookCommand}. This page leaves that hook and the other program as they are.
              </p>
            ))}
            {imported.actions.map((name) => (
              <p key={name}>An action rule named {name} uses this command too.</p>
            ))}
            <button type="button" data-testid="ask-import-accept" disabled={busy || !imported.found} onClick={() => {
              void run(async () => {
                const bridge = api();
                if (!bridge) return;
                const next = await bridge.askImportAccept();
                configFile.current = "";
                personaFile.current = "";
                setImported(null);
                setScreen(next);
                const created = next.profiles.at(-1);
                if (created) choose(created.profile.id, next);
              });
            }}>
              Accept
            </button>
            <button type="button" className="ghost" data-testid="ask-import-discard" disabled={busy} onClick={() => {
              void run(async () => {
                const bridge = api();
                if (!bridge) return;
                configFile.current = "";
                personaFile.current = "";
                setImported(null);
                setScreen(await bridge.askImportDiscard());
              });
            }}>
              Discard
            </button>
          </div>
        )}
      </div>
      {draft && draft.persona === "" && <p>{SAMPLE_PERSONA}</p>}
    </section>
  );
}

function voiceOptions(voices: readonly string[], current: string): string[] {
  const names = voices.filter(Boolean);
  if (current && !names.includes(current)) return [current, ...names];
  return names;
}

function togglePlatform(current: readonly AskPlatform[], platform: AskPlatform, on: boolean): AskPlatform[] {
  const next = on ? [...current, platform] : current.filter((item) => item !== platform);
  const unique = [...new Set(next)];
  return unique.length > 0 ? unique : [...current];
}

function toggleKey(current: readonly LiveValueKey[], key: LiveValueKey, on: boolean): LiveValueKey[] {
  const next = on ? [...current, key] : current.filter((item) => item !== key);
  return [...new Set(next)];
}

function spendLine(view: AskProfileView): string {
  const money = view.spend.spent.toFixed(2);
  const base = view.spend.remaining === null
    ? `About $${money} estimated. No limit is set.`
    : `About $${money} estimated. $${view.spend.remaining.toFixed(2)} left of the limit.`;
  return view.spend.warn ? `${base} The estimate has reached the warning amount.` : base;
}

function NumberInput({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label>
      {label}
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onChange(next);
        }}
      />
    </label>
  );
}

function OptionalNumber({ label, hint, value, onChange }: { label: string; hint?: string; value: number | null; onChange: (value: number | null) => void }) {
  return (
    <label>
      {label}
      {hint && <span className="field-help">{hint}</span>}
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

function Lines({ label, value, onChange }: { label: string; value: readonly string[]; onChange: (value: string[]) => void }) {
  return (
    <label>
      {label}
      <textarea rows={4} value={value.join("\n")} onChange={(event) => onChange(event.target.value.split("\n"))} />
    </label>
  );
}

function NameRows({ rows, onChange }: { rows: readonly AskNameRow[]; onChange: (rows: AskNameRow[]) => void }) {
  return (
    <fieldset>
      <legend>Game names</legend>
      {rows.map((row, index) => (
        <div className="row" key={index}>
          <input value={row.from} aria-label="Category name" onChange={(event) => onChange(rows.map((item, at) => at === index ? { ...item, from: event.target.value } : item))} />
          <input value={row.to} aria-label="Spoken name" onChange={(event) => onChange(rows.map((item, at) => at === index ? { ...item, to: event.target.value } : item))} />
          <button type="button" className="ghost" onClick={() => onChange(rows.filter((_, at) => at !== index))}>Remove</button>
        </div>
      ))}
      <button type="button" className="ghost" onClick={() => onChange([...rows, { from: "", to: "" }])}>Add a game name</button>
    </fieldset>
  );
}

function Regulars({ rows, onChange }: { rows: readonly AskRegular[]; onChange: (rows: AskRegular[]) => void }) {
  return (
    <fieldset>
      <legend>Regulars</legend>
      {rows.map((row, index) => (
        <div className="row" key={index}>
          <input value={row.name} aria-label="Regular" onChange={(event) => onChange(rows.map((item, at) => at === index ? { ...item, name: event.target.value } : item))} />
          <input
            value={row.aliases.join(", ")}
            aria-label="Aliases"
            onChange={(event) => onChange(rows.map((item, at) => at === index ? { ...item, aliases: event.target.value.split(",").map((alias) => alias.trim()).filter(Boolean) } : item))}
          />
          <button type="button" className="ghost" onClick={() => onChange(rows.filter((_, at) => at !== index))}>Remove</button>
        </div>
      ))}
      <button type="button" className="ghost" onClick={() => onChange([...rows, { name: "", aliases: [] }])}>Add a regular</button>
    </fieldset>
  );
}

function Variables({ rows, onChange }: { rows: readonly AskVariable[]; onChange: (rows: AskVariable[]) => void }) {
  return (
    <fieldset>
      <legend>Occasional lines</legend>
      {rows.map((row, index) => (
        <div className="row" key={index}>
          <input value={row.key} aria-label="Line name" onChange={(event) => onChange(rows.map((item, at) => at === index ? { ...item, key: event.target.value } : item))} />
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            aria-label="Weight"
            value={row.weight}
            onChange={(event) => onChange(rows.map((item, at) => at === index ? { ...item, weight: Number(event.target.value) } : item))}
          />
          <input value={row.hint} aria-label="Hint" onChange={(event) => onChange(rows.map((item, at) => at === index ? { ...item, hint: event.target.value } : item))} />
          <button type="button" className="ghost" onClick={() => onChange(rows.filter((_, at) => at !== index))}>Remove</button>
        </div>
      ))}
      <button type="button" className="ghost" onClick={() => onChange([...rows, { key: "", weight: 0, hint: "" }])}>Add a line</button>
    </fieldset>
  );
}
