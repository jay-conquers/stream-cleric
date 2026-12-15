import { useEffect, useState } from "react";
import { api } from "../api";
import { CheckRow } from "./CheckRow";
import {
  SAMPLE_PERSONA,
  XAI_CHAT_COMPLETIONS,
  newAskPersona,
  type AskAnswerer,
  type AskAudience,
  type AskNameRow,
  type AskOutput,
  type AskPersona,
  type AskPlatform,
  type AskPreset,
  type AskProfile,
  type AskRegular,
  type AskVariable,
} from "../../shared/ask-ai";
import { blockedWordsNote, type SharedBlockedWords } from "../../shared/blocked-words";
import { SubNav } from "./SubNav";
import { useAsyncAction } from "./useAsyncAction";
import { LIVE_VALUE_KEYS, type LiveValueKey } from "../../shared/live-snapshot";
import type { AskProfileView, AskScreen } from "../../shared/ask-desk";

const EMPTY: AskScreen = { profiles: [], voices: [], message: "" };

const ASK_PANES = [
  { id: "says", label: "What it says" },
  { id: "runs", label: "How it runs" },
] as const;

/**
 * Ask is configured here. The API key is typed once and is not shown again.
 * An old answer config is imported from Settings → Integrations.
 */
export function AskView({
  initial,
  onOpenBot,
  sharedBlocked,
}: {
  initial?: AskScreen;
  onOpenBot?: () => void;
  sharedBlocked?: SharedBlockedWords | null;
}) {
  const first = initial?.profiles[0];
  const [screen, setScreen] = useState<AskScreen>(initial ?? EMPTY);
  const [selected, setSelected] = useState(first?.profile.id ?? "");
  const [draft, setDraft] = useState<AskProfile | null>(first?.profile ?? null);
  const [fetchedShared, setFetchedShared] = useState<SharedBlockedWords | null>(null);
  const shared = sharedBlocked !== undefined ? sharedBlocked : fetchedShared;
  const [key, setKey] = useState("");
  const [hookSecret, setHookSecret] = useState("");
  const [question, setQuestion] = useState("");
  const { busy, error, run } = useAsyncAction("Ask could not save that.");
  const [askPane, setAskPane] = useState<"says" | "runs">("says");
  const [personaAt, setPersonaAt] = useState(0);
  const [facts, setFacts] = useState("");

  useEffect(() => {
    if (sharedBlocked !== undefined) return;
    let gone = false;
    const load = api()?.blockedWords;
    if (!load) return;
    void load().then((next) => {
      if (!gone) setFetchedShared(next);
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [sharedBlocked]);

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

  function choose(id: string, source: AskScreen = screen): void {
    const next = source.profiles.find((item) => item.profile.id === id);
    setSelected(id);
    setDraft(next ? next.profile : null);
    setKey("");
    setHookSecret("");
    setPersonaAt(0);
    setFacts((next?.recall?.facts ?? []).join("\n"));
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
          New answer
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

      {!draft && <p>No answers yet.</p>}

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
            Voice when a persona does not set one
            <select value={draft.piperVoice} onChange={(event) => patch({ piperVoice: event.target.value })}>
              <option value="">Current speech voice</option>
              {voiceOptions(screen.voices, draft.piperVoice).map((voice) => (
                <option key={voice} value={voice}>{voice}</option>
              ))}
            </select>
          </label>
          {view.voiceNote && <p>{view.voiceNote}</p>}
          <SubNav
            label="Ask"
            className="ask-sub"
            testId="ask-sub"
            items={ASK_PANES}
            value={askPane}
            itemTestId={(id) => `ask-tab-${id}`}
            onChange={setAskPane}
          />
          <div className="ask-pane" hidden={askPane !== "says"} data-testid="ask-pane-says">
          <h3>Personas</h3>
          <p className="count">
            Chat uses !{draft.command || "ask"} and a name, then the question. A question that does not start with a name uses the default persona. !askjeeves still asks Jeeves.
          </p>
          <label>
            Default persona
            <select
              data-testid="ask-default-persona"
              value={draft.defaultPersonaId}
              onChange={(event) => patch({ defaultPersonaId: event.target.value })}
            >
              {draft.personas.map((persona) => (
                <option key={persona.id} value={persona.id}>{persona.name}</option>
              ))}
            </select>
          </label>
          <Personas
            personas={draft.personas}
            selected={Math.min(personaAt, Math.max(0, draft.personas.length - 1))}
            voices={screen.voices}
            onSelect={setPersonaAt}
            onChange={(personas) => patch({ personas, defaultPersonaId: personas.some((persona) => persona.id === draft.defaultPersonaId) ? draft.defaultPersonaId : (personas[0]?.id ?? draft.defaultPersonaId) })}
          />
          <p className="count">The sample is a generic co-host. Turn on the game value if the persona should say what you are playing. Each persona keeps its own voice.</p>
          <NumberInput label="Answer words" value={draft.answerWords} onChange={(answerWords) => patch({ answerWords })} />
          <h3>Variety</h3>
          <NumberInput label="Recent answers to avoid" value={draft.varietyCount} onChange={(varietyCount) => patch({ varietyCount })} />
          <p className="count">The model sees the opening words only, with an instruction to vary. A persona can set its own window.</p>
          <Lines label="Phrases to avoid" value={draft.avoidPhrases} onChange={(avoidPhrases) => patch({ avoidPhrases })} />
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
          <h3>Filters</h3>
          <Lines label="Pre-filter" value={draft.prefilter} onChange={(prefilter) => patch({ prefilter })} />
          <Lines label="Canned lines" value={draft.cannedLines} onChange={(cannedLines) => patch({ cannedLines })} />
          <label>
            Error answer
            <input value={draft.errorAnswer} onChange={(event) => patch({ errorAnswer: event.target.value })} />
          </label>
          <label>
            Blocked answer
            <input value={draft.blockedAnswer} onChange={(event) => patch({ blockedAnswer: event.target.value })} />
          </label>
          <section data-testid="ask-blocked-note">
            <p className="form-note">
              {shared ? blockedWordsNote("ask", shared.ask, shared.words.length) : "Blocked words are listed on Bot → Moderation."}
            </p>
            <button type="button" className="text-button" data-testid="ask-open-moderation" onClick={() => onOpenBot?.()}>
              Open Bot → Moderation
            </button>
          </section>
          </div>
          <div className="ask-pane" hidden={askPane !== "runs"} data-testid="ask-pane-runs">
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
          <OptionalNumber label="Temperature" hint="Blank leaves the provider default. A persona can override it." value={draft.temperature} onChange={(temperature) => patch({ temperature })} />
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
          <NumberInput label="Timeout (seconds)" value={Math.round(draft.timeoutMs / 1000)} onChange={(seconds) => patch({ timeoutMs: seconds * 1000 })} />
          <NumberInput label="Retries" value={draft.retries} onChange={(retries) => patch({ retries })} />

          <h3>Spend</h3>
          <p data-testid="ask-spend">{spendLine(view)}</p>
          {view.status && <p data-testid="ask-status">{view.status}</p>}
          <OptionalNumber label="Credit (dollars)" value={draft.credit} onChange={(credit) => patch({ credit })} />
          <OptionalNumber label="Warn at (dollars)" value={draft.warnAt} onChange={(warnAt) => patch({ warnAt })} />
          <OptionalNumber label="Price for questions, per million" value={draft.prices.promptPerMillion} onChange={(promptPerMillion) => patch({ prices: { ...draft.prices, promptPerMillion } })} />
          <OptionalNumber label="Price for answers, per million" value={draft.prices.completionPerMillion} onChange={(completionPerMillion) => patch({ prices: { ...draft.prices, completionPerMillion } })} />
          <OptionalNumber label="Price for reasoning, per million" value={draft.prices.reasoningPerMillion} onChange={(reasoningPerMillion) => patch({ prices: { ...draft.prices, reasoningPerMillion } })} />
          <CheckRow checked={draft.stopAtWarn} onChange={(checked) => patch({ stopAtWarn: checked })}>
            Skip questions once the estimate reaches the warning amount
          </CheckRow>

          <h3>Memory</h3>
          <CheckRow checked={draft.memoryEnabled} onChange={(checked) => patch({ memoryEnabled: checked })}>
            Remember recent questions for every persona
          </CheckRow>
          <p className="count">
            Each question gets the last {draft.memoryExchanges} exchanges and {draft.memoryFacts} facts, cut to {draft.memoryChars} characters.
            That slice is about {Math.ceil(draft.memoryChars / 4)} tokens. The full jokes stay on this computer and are not sent back.
          </p>
          <NumberInput label="Exchanges to send" value={draft.memoryExchanges} onChange={(memoryExchanges) => patch({ memoryExchanges })} />
          <NumberInput label="Facts to send" value={draft.memoryFacts} onChange={(memoryFacts) => patch({ memoryFacts })} />
          <NumberInput label="Character budget" value={draft.memoryChars} onChange={(memoryChars) => patch({ memoryChars })} />
          <p data-testid="ask-memory-count">{view.recall?.exchanges ?? 0} remembered exchanges.</p>
          <Lines label="Saved facts" value={facts.split("\n")} onChange={(lines) => setFacts(lines.join("\n"))} />
          <div className="row">
            <button type="button" data-testid="ask-facts-save" disabled={busy} onClick={() => {
              void run(async () => {
                const bridge = api();
                if (!bridge) return;
                const next = await bridge.askMemory(draft.id, "facts", facts.split("\n").map((line) => line.trim()).filter(Boolean));
                setScreen(next);
                const saved = next.profiles.find((item) => item.profile.id === draft.id);
                if (saved) setFacts(saved.recall.facts.join("\n"));
              });
            }}>
              Save facts
            </button>
            <button type="button" data-testid="ask-memory-clear" disabled={busy} onClick={() => {
              void run(async () => {
                const bridge = api();
                if (!bridge) return;
                const next = await bridge.askMemory(draft.id, "clear");
                setScreen(next);
                setFacts("");
              });
            }}>
              Clear memory
            </button>
          </div>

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
          </div>

          <button type="submit" data-testid="ask-save" disabled={busy}>Save profile</button>
        </form>
      )}

      {draft && view && (
        <div className="ask-pane" hidden={askPane !== "runs"} data-testid="ask-pane-runs-key">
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
            Persona
            <select data-testid="ask-test-persona" value={draft.personas[Math.min(personaAt, Math.max(0, draft.personas.length - 1))]?.id ?? ""} onChange={(event) => {
              const index = draft.personas.findIndex((persona) => persona.id === event.target.value);
              if (index >= 0) setPersonaAt(index);
            }}>
              {draft.personas.map((persona) => (
                <option key={persona.id} value={persona.id}>{persona.name}</option>
              ))}
            </select>
          </label>
          <label>
            Question
            <input data-testid="ask-test-question" value={question} onChange={(event) => setQuestion(event.target.value)} />
          </label>
          <button type="button" data-testid="ask-test" disabled={busy} onClick={() => {
            const personaId = draft.personas[Math.min(personaAt, Math.max(0, draft.personas.length - 1))]?.id ?? "";
            void run(async () => {
              const bridge = api();
              if (!bridge) return;
              setScreen(await bridge.askTest(draft.id, question, personaId));
            });
          }}>
            Test
          </button>
        </div>
      )}

      <p className="count">
        An old answer config is imported from Settings → Integrations.
      </p>
      {draft && draft.personas.every((persona) => persona.prompt.trim() === "") && askPane === "says" && <p>{SAMPLE_PERSONA}</p>}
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

function Personas({
  personas,
  selected,
  voices,
  onSelect,
  onChange,
}: {
  personas: readonly AskPersona[];
  selected: number;
  voices: readonly string[];
  onSelect: (index: number) => void;
  onChange: (personas: AskPersona[]) => void;
}) {
  const persona = personas[selected];
  function update(partial: Partial<AskPersona>): void {
    if (!persona) return;
    onChange(personas.map((item, index) => index === selected ? { ...item, ...partial } : item));
  }
  function move(delta: number): void {
    const next = selected + delta;
    if (!persona || next < 0 || next >= personas.length) return;
    const copy = [...personas];
    const [item] = copy.splice(selected, 1);
    if (!item) return;
    copy.splice(next, 0, item);
    onChange(copy);
    onSelect(next);
  }
  return (
    <fieldset data-testid="ask-personas">
      <legend>Characters</legend>
      <div className="row">
        {personas.map((item, index) => (
          <button type="button" key={item.id} className={index === selected ? "primary" : "ghost"} onClick={() => onSelect(index)}>
            {item.name || item.id}
          </button>
        ))}
        <button type="button" className="ghost" data-testid="ask-persona-add" onClick={() => {
          const created = uniquePersona(personas, newAskPersona("Persona"));
          onChange([...personas, created]);
          onSelect(personas.length);
        }}>
          Add persona
        </button>
      </div>
      {persona && (
        <>
          <div className="row">
            <button type="button" className="ghost" disabled={selected === 0} onClick={() => move(-1)}>Move up</button>
            <button type="button" className="ghost" disabled={selected >= personas.length - 1} onClick={() => move(1)}>Move down</button>
            <button type="button" className="ghost" disabled={personas.length < 2} onClick={() => {
              onChange(personas.filter((_, index) => index !== selected));
              onSelect(Math.max(0, selected - 1));
            }}>
              Delete persona
            </button>
          </div>
          <label>
            Name
            <input data-testid="ask-persona-name" value={persona.name} onChange={(event) => update({ name: event.target.value })} />
          </label>
          <label>
            Aliases
            <input
              value={persona.aliases.join(", ")}
              placeholder="Comma separated"
              onChange={(event) => update({ aliases: event.target.value.split(",").map((alias) => alias.trim()).filter(Boolean) })}
            />
          </label>
          <label>
            Persona
            <textarea data-testid="ask-persona" rows={6} value={persona.prompt} onChange={(event) => update({ prompt: event.target.value })} />
          </label>
          <label>
            Voice
            <select data-testid="ask-persona-voice" value={persona.voice} onChange={(event) => update({ voice: event.target.value })}>
              <option value="">Profile voice</option>
              {voiceOptions(voices, persona.voice).map((voice) => (
                <option key={voice} value={voice}>{voice}</option>
              ))}
            </select>
          </label>
          <label>
            Voice file
            <input
              data-testid="ask-persona-model"
              value={persona.voiceModel}
              placeholder="Blank uses the Speech page voice file"
              onChange={(event) => update({ voiceModel: event.target.value })}
            />
          </label>
          <p className="count">A voice is a speaker in the voice file, such as the one already set on the Speech page. Each queued answer keeps the voice it was given.</p>
          <h3>Overrides and occasional lines</h3>
            <label>
              Model
              <input value={persona.model} placeholder="Blank uses the profile model" onChange={(event) => update({ model: event.target.value })} />
            </label>
            <OptionalNumber label="Temperature" hint="Blank uses the profile. 0 to 2." value={persona.temperature} onChange={(temperature) => update({ temperature })} />
            <NullableLines label="Phrases to avoid" value={persona.avoidPhrases} onChange={(avoidPhrases) => update({ avoidPhrases })} />
            <NullableLines label="Canned lines" value={persona.cannedLines} onChange={(cannedLines) => update({ cannedLines })} />
            <label>
              Blocked answer
              <input
                value={persona.blockedAnswer ?? ""}
                placeholder="Blank uses the profile"
                onChange={(event) => update({ blockedAnswer: event.target.value ? event.target.value : null })}
              />
            </label>
            <OptionalNumber label="Answer words" value={persona.answerWords} onChange={(answerWords) => update({ answerWords: answerWords === null ? null : Math.round(answerWords) })} />
            <OptionalNumber label="History window" hint="Blank uses the profile window." value={persona.varietyCount} onChange={(varietyCount) => update({ varietyCount: varietyCount === null ? null : Math.round(varietyCount) })} />
            <h3>Off unless you turn them on</h3>
            <NumberInput label="Joke chance" value={persona.jokeChance} onChange={(jokeChance) => update({ jokeChance })} />
            <label>
              Joke hint
              <input value={persona.jokeHint} onChange={(event) => update({ jokeHint: event.target.value })} />
            </label>
            <CheckRow checked={persona.cranky} onChange={(checked) => update({ cranky: checked })}>
              Cranky tone
            </CheckRow>
            <Lines label="Walk-back lines" value={persona.walkbackStyles} onChange={(walkbackStyles) => update({ walkbackStyles })} />
            <p className="count">An empty walk-back list adds nothing. One line is picked when the list has lines.</p>
            <Variables rows={persona.variables} onChange={(variables) => update({ variables })} />
        </>
      )}
    </fieldset>
  );
}

function uniquePersona(personas: readonly AskPersona[], created: AskPersona): AskPersona {
  let id = created.id || "persona";
  let n = 2;
  const taken = new Set(personas.map((persona) => persona.id));
  while (taken.has(id)) {
    id = `${created.id}${n}`.slice(0, 40);
    n += 1;
  }
  return id === created.id ? created : { ...created, id };
}

function NullableLines({ label, value, onChange }: { label: string; value: readonly string[] | null; onChange: (value: string[] | null) => void }) {
  return (
    <label>
      {label}
      <textarea
        rows={3}
        placeholder="Blank uses the profile"
        value={value ? value.join("\n") : ""}
        onChange={(event) => {
          const text = event.target.value;
          onChange(text.trim() ? text.split("\n") : null);
        }}
      />
    </label>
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
