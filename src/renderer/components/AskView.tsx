import { useEffect, useRef, useState } from "react";
import { allows, api } from "../api";
import { CheckRow } from "./CheckRow";
import { ConfirmDialog } from "./ConfirmDialog";
import { OverlayJump, type OverlayFocus } from "./OverlayJump";
import { PathField } from "./SpeechCardSettings";
import { UnsavedChangesBar } from "./UnsavedChangesBar";
import { useDirtyDraft } from "./useDirtyDraft";
import { useUnsavedLeave } from "./useUnsavedLeave";
import { SPEECH_CARD_HOME } from "../../shared/tts-builtin";
import {
  ASK_BASE_VOICE_WARNING,
  ASK_CHARACTER_PLAIN,
  SAMPLE_PERSONA,
  XAI_CHAT_COMPLETIONS,
  askNeedsBaseVoice,
  newAskPersona,
  newAskProfile,
  resolveAskCharacterVoice,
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
import { LIVE_VALUE_KEYS, liveValueLabel, type LiveValueKey } from "../../shared/live-snapshot";
import type { AskProfileView, AskScreen } from "../../shared/ask-desk";
import type { TtsPanel } from "../../shared/tts";
import { CHARACTER_GPU_NOTE, CHARACTER_RIGHTS_NOTE, CHARACTER_VOICE_MISSING_NOTE, characterSetupBlocker } from "../../shared/character-voice";
import { filterVoiceCatalog, voiceCatalogFacets, voiceLanguageName } from "../../shared/voice-catalog";
import { CharacterVoicePicker, characterEngineReady } from "./CharacterVoicePicker";
import { commandName } from "../../shared/values";
import { useAsyncAction } from "./useAsyncAction";

const EMPTY: AskScreen = { profiles: [], voices: [], message: "" };

const MENTION_GROUPS: { legend: string; keys: LiveValueKey[] }[] = [
  { legend: "This stream", keys: ["game", "title", "live", "uptime", "viewers", "latestTip", "latestTipAmount"] },
  { legend: "Twitch", keys: LIVE_VALUE_KEYS.filter((key) => key.startsWith("twitch.")) },
  { legend: "YouTube", keys: LIVE_VALUE_KEYS.filter((key) => key.startsWith("youtube.")) },
  { legend: "Kick", keys: LIVE_VALUE_KEYS.filter((key) => key.startsWith("kick.")) },
  { legend: "Rumble", keys: LIVE_VALUE_KEYS.filter((key) => key.startsWith("rumble.")) },
  { legend: "Desk", keys: ["obs.scene", "obs.streaming", "obs.recording", "soundtimers.track"] },
];

interface SheetState {
  draft: AskProfile;
  personaId: string;
  facts: string;
  key: string;
  hookSecret: string;
  question: string;
  needKey: boolean;
  /** True only for a character that has not been saved yet. Its id follows the name. */
  fresh: boolean;
  baseline: AskSnapshot;
}

/**
 * Ask is a list of characters. One sheet saves a character.
 * The API key is typed once and is not shown again.
 */
export function AskView({
  initial,
  onOpenSafety,
  onOpenOverlay,
  sharedBlocked,
}: {
  initial?: AskScreen;
  /** Opens the Safety rail on the Chat view, where the shared blocked-words list is edited. */
  onOpenSafety?: () => void;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  sharedBlocked?: SharedBlockedWords | null;
}) {
  const [screen, setScreen] = useState<AskScreen>(initial ?? EMPTY);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [speech, setSpeech] = useState<TtsPanel | null>(null);
  const [fetchedShared, setFetchedShared] = useState<SharedBlockedWords | null>(null);
  const shared = sharedBlocked !== undefined ? sharedBlocked : fetchedShared;
  const { busy, error, run } = useAsyncAction("Ask could not save that.");
  const dirty = useDirtyDraft(sheet ? liveSnapshot(sheet) : null, sheet ? sheet.baseline : null);
  const [confirming, setConfirming] = useState<{ message: string; yes: () => void } | null>(null);
  /** The last profile a sheet save actually persisted, with the persona it saved. Read by the delete-character guard path. */
  const lastSavedRef = useRef<{ draft: AskProfile; personaId: string } | null>(null);
  const confirmingRef = useRef(confirming);
  useEffect(() => {
    confirmingRef.current = confirming;
  }, [confirming]);

  const sheetOpen = sheet !== null;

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
    if (!bridge?.askScreen) return;
    let gone = false;
    void (async () => {
      const next = await bridge.askScreen();
      if (gone) return;
      if (next.missingFile && next.profiles.length === 0 && !next.message) {
        try {
          const seeded = await bridge.askCreate();
          if (!gone) setScreen(seeded);
          return;
        } catch {
          if (!gone) setScreen(next);
          return;
        }
      }
      setScreen(next);
    })().catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    if (!sheetOpen) return;
    const load = api()?.ttsState;
    if (!load) return;
    let gone = false;
    let timer = 0;
    const tick = (): void => {
      void load().then((panel) => {
        if (!gone) setSpeech(panel);
      }).catch(() => undefined);
    };
    tick();
    timer = window.setInterval(tick, document.visibilityState === "hidden" ? 4000 : 1000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [sheetOpen]);

  function tryClose(): void {
    leave.guard(() => setSheet(null));
  }

  function discardSheet(): void {
    setSheet((current) => {
      if (!current) return current;
      return {
        ...current,
        draft: copyProfile(current.baseline.draft),
        facts: current.baseline.facts,
        key: current.baseline.key,
        hookSecret: current.baseline.hook,
      };
    });
  }

  function openSheet(draft: AskProfile, personaId: string, facts: string): void {
    const next: SheetState = {
      draft,
      personaId,
      facts,
      key: "",
      hookSecret: "",
      question: "",
      needKey: false,
      fresh: false,
      baseline: emptySnapshot(),
    };
    next.baseline = snapshot(next);
    setSheet(next);
  }

  function factsFor(id: string): string {
    return (screen.profiles.find((item) => item.profile.id === id)?.recall.facts ?? []).join("\n");
  }

  function addCharacter(): void {
    const host = screen.profiles.find((item) => item.profile.command === "ask")?.profile ?? screen.profiles[0]?.profile;
    const base = host ? copyProfile(host) : newAskProfile("ask");
    const created = blankCharacter(base.personas);
    const personas = host ? [...base.personas, created] : [created];
    const draft = { ...base, personas, defaultPersonaId: personas[0]?.id ?? base.defaultPersonaId };
    const next: SheetState = {
      draft,
      personaId: created.id,
      facts: host ? factsFor(host.id) : "",
      key: "",
      hookSecret: "",
      question: "",
      needKey: false,
      fresh: true,
      baseline: emptySnapshot(),
    };
    next.baseline = snapshot(next);
    setSheet(next);
  }

  function settle(saved: Saved, question: string, needKey: boolean): void {
    const view = saved.screen.profiles.find((item) => item.profile.id === saved.draft.id);
    const facts = (view?.recall.facts ?? []).join("\n");
    const next: SheetState = {
      draft: saved.draft,
      personaId: saved.personaId,
      facts,
      key: "",
      hookSecret: "",
      question,
      needKey,
      fresh: false,
      baseline: emptySnapshot(),
    };
    next.baseline = snapshot(next);
    setScreen(saved.screen);
    setSheet(next);
  }

  async function persist(current: SheetState): Promise<Saved | null> {
    const bridge = api();
    if (!bridge) return null;
    const persona = current.draft.personas.find((item) => item.id === current.personaId);
    if (!persona) throw new Error("That character is missing.");
    const name = persona.name.trim();
    if (!name) throw new Error("Type a name.");
    const others = current.draft.personas.filter((item) => item.id !== persona.id);
    if (others.some((item) => item.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new Error("Another character already uses that name.");
    }
    const named = applyName(persona, name, others, current.fresh);
    const personas = current.draft.personas.map((item) => item.id === persona.id ? named : item);
    const first = personas[0];
    const draft = { ...current.draft, personas, defaultPersonaId: first?.id ?? current.draft.defaultPersonaId };
    let next = await bridge.askSave(draft);
    if (current.key.trim()) next = await bridge.askSetKey(draft.id, current.key.trim());
    if (current.hookSecret.trim()) next = await bridge.askSetHook(draft.id, current.hookSecret.trim());
    const facts = current.facts.split("\n").map((line) => line.trim()).filter(Boolean);
    const savedView = next.profiles.find((item) => item.profile.id === draft.id);
    const previous = savedView?.recall.facts ?? [];
    const same = previous.length === facts.length && previous.every((line, index) => line === facts[index]);
    if (!same) next = await bridge.askMemory(draft.id, "facts", facts);
    const stored = next.profiles.find((item) => item.profile.id === draft.id)?.profile ?? draft;
    return { screen: next, draft: stored, personaId: named.id };
  }

  async function saveSheet(): Promise<void> {
    const current = sheet;
    if (!current) return;
    if (screen.message) throw new Error(screen.message);
    const saved = await persist(current);
    if (!saved) throw new Error("Ask could not save that.");
    lastSavedRef.current = { draft: saved.draft, personaId: saved.personaId };
    settle(saved, current.question, false);
  }

  const leave = useUnsavedLeave({ dirty, onSave: saveSheet });

  /** Deletes one character from `base`. The whole command goes when it was the only character. */
  async function performDelete(base: AskProfile, personaId: string): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    if (base.personas.length < 2) {
      setScreen(await bridge.askDelete(base.id));
      setSheet(null);
      return;
    }
    const personas = base.personas.filter((item) => item.id !== personaId);
    const first = personas[0];
    setScreen(await bridge.askSave({ ...base, personas, defaultPersonaId: first?.id ?? base.defaultPersonaId }));
    setSheet(null);
  }

  /**
   * Delete-character goes through the same leave guard as navigation when
   * the sheet has unsaved changes, instead of silently saving every other
   * edit as a side effect. Save in the dialog saves the sheet first, then
   * the delete runs on the saved profile; Discard runs it on the last
   * saved profile, so the pending edits are dropped, not persisted.
   */
  function confirmDeletePersona(): void {
    const current = sheet;
    if (!current) return;
    const personaId = current.personaId;
    if (!dirty) {
      void run(() => performDelete(current.draft, personaId));
      return;
    }
    const baselineDraft = copyProfile(current.baseline.draft);
    const savedBefore = lastSavedRef.current;
    leave.guard(() => {
      const saved = lastSavedRef.current;
      const base = saved && saved !== savedBefore ? saved : { draft: baselineDraft, personaId };
      void run(() => performDelete(base.draft, base.personaId));
    });
  }

  useEffect(() => {
    if (!sheetOpen) return;
    function onKey(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (confirmingRef.current) {
        setConfirming(null);
        return;
      }
      if (leave.openRef.current) {
        leave.cancel();
        return;
      }
      leave.guard(() => setSheet(null));
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [sheetOpen, leave]);

  const persona = sheet?.draft.personas.find((item) => item.id === sheet.personaId) ?? null;
  const view = screen.profiles.find((item) => item.profile.id === sheet?.draft.id) ?? null;
  const locked = Boolean(screen.message);

  return (
    <section className="settings ask-page" data-testid="ask-page">
      <UnsavedChangesBar
        dirty={dirty}
        saving={busy}
        suspendShortcut={leave.promptOpen}
        error={error || null}
        onSave={saveSheet}
        onDiscard={discardSheet}
      />
      <h2>Ask</h2>
      <p className="count">
        Viewers type !ask, a name, and a question. If they leave the name off, your first character answers.
      </p>
      {screen.message && <p className="banner">{screen.message}</p>}
      {error && <p className="banner">{error}</p>}
      {!sheet && (
        <>
          {screen.profiles.length === 0 && !screen.message && (
            <p>No characters yet. Add one and viewers can ask them in chat.</p>
          )}
          {screen.profiles.map((item) => (
            <CharacterList
              key={item.profile.id}
              view={item}
              busy={busy || locked}
              showCommand={screen.profiles.length > 1}
              onEdit={(personaId) => openSheet(copyProfile(item.profile), personaId, item.recall.facts.join("\n"))}
              onMove={(index, delta) => {
                const personas = movePersonas(item.profile.personas, index, delta);
                if (!personas) return;
                void run(async () => {
                  const bridge = api();
                  if (!bridge) return;
                  const first = personas[0];
                  setScreen(await bridge.askSave({
                    ...item.profile,
                    personas,
                    defaultPersonaId: first?.id ?? item.profile.defaultPersonaId,
                  }));
                });
              }}
            />
          ))}
          <button type="button" className="primary" data-testid="ask-add" disabled={busy || locked} onClick={addCharacter}>
            Add a character
          </button>
          <BlockedNote shared={shared} onOpen={onOpenSafety} />
          <p className="count">An old answer config is imported from Settings → Integrations.</p>
        </>
      )}
      {sheet && persona && (
        <form data-testid="ask-sheet" onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const saved = await persist(sheet);
            if (!saved) return;
            setScreen(saved.screen);
            setSheet(null);
          });
        }}>
          <button type="button" className="ghost" onClick={tryClose}>Characters</button>
          <div data-testid="ask-primary">
            <label>
              Name
              <span className="field-help">This is the word in chat. Viewers type !{sheet.draft.command || "ask"} and this name.</span>
              <input data-testid="ask-name" value={persona.name} onChange={(event) => patchPersona(setSheet, sheet.personaId, { name: event.target.value })} />
            </label>
            <label>
              How they talk
              <span className="field-help">A few sentences is enough. Say who they are and about how long they should talk.</span>
              <textarea
                data-testid="ask-persona"
                rows={6}
                placeholder={SAMPLE_PERSONA}
                value={persona.prompt}
                onChange={(event) => patchPersona(setSheet, sheet.personaId, { prompt: event.target.value })}
              />
            </label>
            <CharacterVoice
              persona={persona}
              voices={voiceChoices(screen.voices, speech, persona.voice)}
              speech={speech}
              busy={busy}
              onChange={(partial) => patchPersona(setSheet, sheet.personaId, partial)}
              onSpeech={setSpeech}
              run={run}
            />
            <AskCharacterVoice
              persona={persona}
              profileVoice={sheet.draft.piperVoice}
              speech={speech}
              busy={busy}
              onChange={(partial) => patchPersona(setSheet, sheet.personaId, partial)}
              onSpeech={setSpeech}
              run={run}
            />
            <h3>Try it</h3>
            <p className="count">This stays on this computer. It is not posted to chat.</p>
            {view?.keySaved && !sheet.needKey ? (
              <p data-testid="ask-key-status">
                A key is saved.{" "}
                <button type="button" className="text-button" onClick={() => setSheet((current) => current ? { ...current, needKey: true } : current)}>
                  Replace key
                </button>
              </p>
            ) : (
              <>
                <p data-testid="ask-key-status">Add an xAI key to hear a line.</p>
                <label>
                  Key
                  <input
                    type="password"
                    data-testid="ask-key"
                    autoComplete="off"
                    value={sheet.key}
                    onChange={(event) => setSheet((current) => current ? { ...current, key: event.target.value } : current)}
                  />
                </label>
              </>
            )}
            <label>
              Question
              <input
                data-testid="ask-test-question"
                value={sheet.question}
                onChange={(event) => setSheet((current) => current ? { ...current, question: event.target.value } : current)}
              />
            </label>
            <button type="button" data-testid="ask-hear" disabled={busy || locked} onClick={() => {
              void run(async () => {
                if (!sheet.question.trim()) throw new Error("Type a question to hear.");
                const saved = await persist(sheet);
                if (!saved) return;
                const savedView = saved.screen.profiles.find((item) => item.profile.id === saved.draft.id);
                if (!savedView?.keySaved) {
                  settle(saved, sheet.question, true);
                  return;
                }
                const bridge = api();
                if (!bridge) return;
                const tested = await bridge.askTest(saved.draft.id, sheet.question.trim(), saved.personaId);
                settle({ ...saved, screen: tested }, sheet.question, false);
              });
            }}>
              Hear it
            </button>
          </div>

          <details className="more-disclosure" data-testid="ask-sec-who-can-ask">
            <summary>Command &amp; who can ask</summary>
            <label>
              Other names viewers can type
              <span className="field-help">Comma separated. Viewers type !{sheet.draft.command || "ask"} and one of these, the same as the character's name.</span>
              <input
                value={persona.aliases.join(", ")}
                placeholder="Comma separated"
                onChange={(event) => patchPersona(setSheet, sheet.personaId, {
                  aliases: event.target.value.split(",").map((alias) => alias.trim()).filter(Boolean),
                })}
              />
            </label>
            <CheckRow id="ask-enabled" checked={sheet.draft.enabled} disabled={busy} onChange={(checked) => patchDraft(setSheet, { enabled: checked })}>
              Enabled
            </CheckRow>
            <label>
              Command
              <input data-testid="ask-command" value={sheet.draft.command} onChange={(event) => patchDraft(setSheet, { command: event.target.value.replace(/^!+/, "") })} />
            </label>
            <button type="button" className="ghost" data-testid="ask-create" disabled={busy || locked} onClick={() => {
              const create = (): void => {
                void run(async () => {
                  const bridge = api();
                  if (!bridge) return;
                  setScreen(await bridge.askCreate());
                  setSheet(null);
                });
              };
              leave.guard(create);
            }}>
              New command
            </button>
            <label>
              Who can ask
              <select value={sheet.draft.audience} onChange={(event) => patchDraft(setSheet, { audience: event.target.value as AskAudience })}>
                <option value="everyone">Everyone</option>
                <option value="subs">Subscribers</option>
                <option value="mods">Moderators</option>
              </select>
            </label>
            <fieldset>
              <legend>Platforms</legend>
              {(["twitch", "youtube", "kick"] as const).map((platform) => (
                <CheckRow
                  key={platform}
                  checked={sheet.draft.platforms.includes(platform)}
                  onChange={(checked) => patchDraft(setSheet, { platforms: togglePlatform(sheet.draft.platforms, platform, checked) })}
                >
                  {platform === "twitch" ? "Twitch" : platform === "youtube" ? "YouTube" : "Kick"}
                </CheckRow>
              ))}
            </fieldset>
          </details>

          <details className="more-disclosure" data-testid="ask-sec-say-it">
            <summary>Say it</summary>
            <label>
              Say it
              <select data-testid="ask-output" value={sheet.draft.output} onChange={(event) => patchDraft(setSheet, { output: event.target.value as AskOutput })}>
                <option value="audio">Out loud</option>
                <option value="chat">In chat</option>
                <option value="both">Both</option>
              </select>
            </label>
            {sheet.draft.output === "audio" && (
              <>
                <CheckRow testId="ask-chat-backup" checked={sheet.draft.chatBackup} onChange={(checked) => patchDraft(setSheet, { chatBackup: checked })}>
                  Post in chat if the speech queue is backed up
                </CheckRow>
                <NumberInput
                  label="Backup after (seconds)"
                  testId="ask-chat-backup-sec"
                  value={sheet.draft.chatBackupAfterSec}
                  disabled={!sheet.draft.chatBackup}
                  onChange={(chatBackupAfterSec) => patchDraft(setSheet, { chatBackupAfterSec })}
                />
              </>
            )}
            <label>
              Intro line
              <span className="field-help">The usual line is {"{name} asks, {question}."}</span>
              <input value={sheet.draft.introTemplate} onChange={(event) => patchDraft(setSheet, { introTemplate: event.target.value })} />
            </label>
            <label>
              Chat line
              <input value={sheet.draft.chatTemplate} placeholder="Blank posts the answer" onChange={(event) => patchDraft(setSheet, { chatTemplate: event.target.value })} />
            </label>
            <CheckRow checked={sheet.draft.cardShowAnswer} onChange={(checked) => patchDraft(setSheet, { cardShowAnswer: checked })}>
              Show the answer on the card
            </CheckRow>
            <p className="form-note">The answer shows on the speech card. Move that card on the Speech widget. Volume is on Overlay → Audio.</p>
            <OverlayJump pane="layout" widgetType="builtin.speech" testId="ask-open-card" onOpen={onOpenOverlay}>
              Open the Speech widget
            </OverlayJump>
            <OverlayJump pane="audio" testId="ask-open-audio" onOpen={onOpenOverlay}>
              Open Overlay → Audio
            </OverlayJump>
            <CheckRow checked={sheet.draft.memoryEnabled} onChange={(checked) => patchDraft(setSheet, { memoryEnabled: checked })}>
              Remember recent questions
            </CheckRow>
            <p className="count">
              When this is on, later questions can refer to earlier ones. The same memory is shared by every character. Jokes already told are not sent back to the model.
            </p>
            <Lines
              label="Things you want every character to know"
              value={sheet.facts.split("\n")}
              onChange={(lines) => setSheet((current) => current ? { ...current, facts: lines.join("\n") } : current)}
            />
            <p data-testid="ask-memory-count">{view?.recall.exchanges ?? 0} remembered exchanges.</p>
            <button type="button" className="ghost" data-testid="ask-memory-clear" disabled={busy || !view} onClick={() => {
              setConfirming({ message: "Forget every remembered question and fact?", yes: () => {
              void run(async () => {
                const bridge = api();
                if (!bridge) return;
                const next = await bridge.askMemory(sheet.draft.id, "clear");
                setScreen(next);
                setSheet((current) => {
                  if (!current) return current;
                  const next = { ...current, facts: "" };
                  next.baseline = { ...current.baseline, facts: "" };
                  return next;
                });
              });
              } });
            }}>
              Forget everything
            </button>
          </details>

          <details className="more-disclosure" data-testid="ask-sec-mentions">
            <summary>What they can mention</summary>
            {MENTION_GROUPS.map((group) => (
              <fieldset key={group.legend}>
                <legend>{group.legend}</legend>
                {group.keys.map((key) => (
                  <CheckRow
                    key={key}
                    checked={sheet.draft.liveContext.includes(key)}
                    onChange={(checked) => patchDraft(setSheet, { liveContext: toggleKey(sheet.draft.liveContext, key, checked) })}
                  >
                    {liveValueLabel(key)}
                  </CheckRow>
                ))}
              </fieldset>
            ))}
            <label>
              Game fallback
              <input value={sheet.draft.gameFallback} onChange={(event) => patchDraft(setSheet, { gameFallback: event.target.value })} />
            </label>
            <NameRows rows={sheet.draft.gameNames} onChange={(gameNames) => patchDraft(setSheet, { gameNames })} />
            <Regulars rows={sheet.draft.regulars} onChange={(regulars) => patchDraft(setSheet, { regulars })} />
            <NumberInput label="Short answers" value={sheet.draft.answerWords} onChange={(answerWords) => patchDraft(setSheet, { answerWords })} />
            <Lines label="Phrases to avoid" value={sheet.draft.avoidPhrases} onChange={(avoidPhrases) => patchDraft(setSheet, { avoidPhrases })} />
            <label>
              Line to say when a question is blocked
              <input value={sheet.draft.blockedAnswer} onChange={(event) => patchDraft(setSheet, { blockedAnswer: event.target.value })} />
            </label>
            <BlockedNote shared={shared} onOpen={onOpenSafety} />
            <button type="button" className="danger" data-testid="ask-delete" disabled={busy || locked} onClick={() => {
              const label = persona.name.trim() || "this character";
              setConfirming({ message: `Delete ${label}? Viewers will not be able to ask them.`, yes: confirmDeletePersona });
            }}>
              Delete this character
            </button>
            {view && (
              <button type="button" className="ghost" disabled={busy || locked} onClick={() => {
                setConfirming({ message: `Delete the !${sheet.draft.command || "ask"} command and its characters?`, yes: () => {
                void run(async () => {
                  const bridge = api();
                  if (!bridge) return;
                  setScreen(await bridge.askDelete(sheet.draft.id));
                  setSheet(null);
                });
                } });
              }}>
                Delete this command
              </button>
            )}
          </details>

          <details className="more-disclosure" data-testid="ask-sec-this-character">
            <summary>This character</summary>
            <label>
              Model
              <input value={persona.model} placeholder="Blank uses the command model" onChange={(event) => patchPersona(setSheet, sheet.personaId, { model: event.target.value })} />
            </label>
            <OptionalNumber label="Temperature" hint="Blank uses the command. 0 to 2." value={persona.temperature} onChange={(temperature) => patchPersona(setSheet, sheet.personaId, { temperature })} />
            <NumberInput label="Joke chance" value={persona.jokeChance} onChange={(jokeChance) => patchPersona(setSheet, sheet.personaId, { jokeChance })} />
            <label>
              Joke hint
              <input value={persona.jokeHint} onChange={(event) => patchPersona(setSheet, sheet.personaId, { jokeHint: event.target.value })} />
            </label>
            <CheckRow checked={persona.cranky} onChange={(checked) => patchPersona(setSheet, sheet.personaId, { cranky: checked })}>
              Cranky tone
            </CheckRow>
            <Lines label="Walk-back lines" value={persona.walkbackStyles} onChange={(walkbackStyles) => patchPersona(setSheet, sheet.personaId, { walkbackStyles })} />
            <p className="count">An empty walk-back list adds nothing. One line is picked when the list has lines. Joke chance starts at 0.</p>
            <Variables rows={persona.variables} onChange={(variables) => patchPersona(setSheet, sheet.personaId, { variables })} />
            <NullableLines label="Phrases to avoid" value={persona.avoidPhrases} onChange={(avoidPhrases) => patchPersona(setSheet, sheet.personaId, { avoidPhrases })} />
            <NullableLines label="Canned lines" value={persona.cannedLines} onChange={(cannedLines) => patchPersona(setSheet, sheet.personaId, { cannedLines })} />
            <label>
              Blocked answer
              <input
                value={persona.blockedAnswer ?? ""}
                placeholder="Blank uses the command"
                onChange={(event) => patchPersona(setSheet, sheet.personaId, { blockedAnswer: event.target.value ? event.target.value : null })}
              />
            </label>
            <OptionalNumber label="Answer words" value={persona.answerWords} onChange={(answerWords) => patchPersona(setSheet, sheet.personaId, { answerWords: answerWords === null ? null : Math.round(answerWords) })} />
            <OptionalNumber label="History window" hint="Blank uses the command window." value={persona.varietyCount} onChange={(varietyCount) => patchPersona(setSheet, sheet.personaId, { varietyCount: varietyCount === null ? null : Math.round(varietyCount) })} />

          </details>

          <details className="more-disclosure" data-testid="ask-sec-who-answers">
            <summary>Who answers</summary>
            <label>
              Answerer
              <select
                data-testid="ask-answerer"
                value={sheet.draft.answerer}
                onChange={(event) => {
                  const answerer = event.target.value as AskAnswerer;
                  patchDraft(setSheet, answerer === "webhook" ? { answerer, webhookWait: true } : { answerer });
                }}
              >
                <option value="builtin">Stream Cleric asks the AI</option>
                <option value="mcp">An assistant answers</option>
                <option value="webhook">My website answers</option>
              </select>
            </label>
            <p className="count">An assistant answers with ask_reply. A website that waits must return {"{ \"answer\": \"...\" }"}.</p>
            {sheet.draft.answerer === "webhook" && (
              <>
                <label>
                  Webhook URL
                  <input data-testid="ask-webhook-url" value={sheet.draft.webhookUrl} onChange={(event) => patchDraft(setSheet, { webhookUrl: event.target.value })} />
                </label>
                <CheckRow checked={sheet.draft.webhookWait} onChange={(checked) => patchDraft(setSheet, { webhookWait: checked })}>
                  Wait for the answer
                </CheckRow>
                <p className="count">The body is signed. Ordinary action webhooks stay a five-second call and drop the body.</p>
                <p data-testid="ask-hook-status">{view?.hookSaved ? "A webhook secret is saved." : "No webhook secret yet."}</p>
                <label>
                  Webhook secret
                  <input
                    type="password"
                    data-testid="ask-hook"
                    autoComplete="off"
                    value={sheet.hookSecret}
                    onChange={(event) => setSheet((current) => current ? { ...current, hookSecret: event.target.value } : current)}
                  />
                </label>
              </>
            )}

          </details>

          <details className="more-disclosure" data-testid="ask-sec-provider">
            <summary>Provider</summary>
            <label>
              Preset
              <select data-testid="ask-preset" value={sheet.draft.preset} onChange={(event) => {
                const preset = event.target.value as AskPreset;
                patchDraft(setSheet, preset === "xai" ? { preset, baseUrl: XAI_CHAT_COMPLETIONS, useMaxCompletionTokens: true } : { preset });
              }}>
                <option value="xai">xAI</option>
                <option value="custom">Custom OpenAI-compatible</option>
              </select>
            </label>
            <label>
              Base URL
              <input
                data-testid="ask-base-url"
                value={sheet.draft.preset === "xai" ? XAI_CHAT_COMPLETIONS : sheet.draft.baseUrl}
                readOnly={sheet.draft.preset === "xai"}
                onChange={(event) => patchDraft(setSheet, { baseUrl: event.target.value })}
              />
            </label>
            <label>
              Model
              <input data-testid="ask-model" value={sheet.draft.model} onChange={(event) => patchDraft(setSheet, { model: event.target.value })} />
            </label>
            <OptionalNumber label="Temperature" hint="Blank leaves the provider default. A character can override it." value={sheet.draft.temperature} onChange={(temperature) => patchDraft(setSheet, { temperature })} />
            <label>
              Reasoning effort
              <input value={sheet.draft.reasoningEffort} placeholder="Blank leaves it off" onChange={(event) => patchDraft(setSheet, { reasoningEffort: event.target.value })} />
            </label>
            <NumberInput label="Max output tokens" value={sheet.draft.maxOutputTokens} onChange={(maxOutputTokens) => patchDraft(setSheet, { maxOutputTokens })} />
            {sheet.draft.preset === "custom" && (
              <CheckRow checked={sheet.draft.useMaxCompletionTokens} onChange={(checked) => patchDraft(setSheet, { useMaxCompletionTokens: checked })}>
                Send max_completion_tokens
              </CheckRow>
            )}
            <NumberInput label="Timeout (seconds)" value={Math.round(sheet.draft.timeoutMs / 1000)} onChange={(seconds) => patchDraft(setSheet, { timeoutMs: seconds * 1000 })} />
            <NumberInput label="Retries" value={sheet.draft.retries} onChange={(retries) => patchDraft(setSheet, { retries })} />

          </details>

          <details className="more-disclosure" data-testid="ask-sec-spend">
            <summary>Spend</summary>
            {view && <p data-testid="ask-spend">{spendLine(view)}</p>}
            {view?.status && <p data-testid="ask-status">{view.status}</p>}
            <OptionalNumber label="Credit (dollars)" value={sheet.draft.credit} onChange={(credit) => patchDraft(setSheet, { credit })} />
            <OptionalNumber label="Warn at (dollars)" value={sheet.draft.warnAt} onChange={(warnAt) => patchDraft(setSheet, { warnAt })} />
            <OptionalNumber label="Price for questions, per million" value={sheet.draft.prices.promptPerMillion} onChange={(promptPerMillion) => patchDraft(setSheet, { prices: { ...sheet.draft.prices, promptPerMillion } })} />
            <OptionalNumber label="Price for answers, per million" value={sheet.draft.prices.completionPerMillion} onChange={(completionPerMillion) => patchDraft(setSheet, { prices: { ...sheet.draft.prices, completionPerMillion } })} />
            <OptionalNumber label="Price for reasoning, per million" hint="Reasoning tokens are already counted in the answer tokens. This rate replaces the answer rate for them, so they are charged once, not twice. Leave it blank and they are charged at the answer rate." value={sheet.draft.prices.reasoningPerMillion} onChange={(reasoningPerMillion) => patchDraft(setSheet, { prices: { ...sheet.draft.prices, reasoningPerMillion } })} />
            <CheckRow checked={sheet.draft.stopAtWarn} onChange={(checked) => patchDraft(setSheet, { stopAtWarn: checked })}>
              Skip questions once the estimate reaches the warning amount
            </CheckRow>

          </details>

          <details className="more-disclosure" data-testid="ask-sec-filters">
            <summary>Filters</summary>
            <Lines label="Pre-filter" testId="ask-prefilter" value={sheet.draft.prefilter} onChange={(prefilter) => patchDraft(setSheet, { prefilter })} />
            <Lines label="Canned lines" value={sheet.draft.cannedLines} onChange={(cannedLines) => patchDraft(setSheet, { cannedLines })} />
            <label>
              Error answer
              <input value={sheet.draft.errorAnswer} onChange={(event) => patchDraft(setSheet, { errorAnswer: event.target.value })} />
            </label>
            <NumberInput label="Recent answers to avoid" value={sheet.draft.varietyCount} onChange={(varietyCount) => patchDraft(setSheet, { varietyCount })} />
            <label>
              Voice when a character does not set one
              <select value={sheet.draft.piperVoice} onChange={(event) => patchDraft(setSheet, { piperVoice: event.target.value })}>
                <option value="">Same voice as Speech</option>
                {voiceChoices(screen.voices, speech, sheet.draft.piperVoice).map((voice) => (
                  <option key={voice} value={voice}>{voice}</option>
                ))}
              </select>
            </label>
            {view?.voiceNote && <p>{view.voiceNote}</p>}

          </details>

          <details className="more-disclosure" data-testid="ask-sec-answer-card">
            <summary>Answer card</summary>
            <p className="form-note">These numbers apply only when they are not {SPEECH_CARD_HOME.x} and {SPEECH_CARD_HOME.y}. Otherwise the Speech widget places the card. Blank volume uses Overlay → Audio.</p>
            <NumberInput label="Card X" testId="ask-card-x" value={sheet.draft.cardX} onChange={(cardX) => patchDraft(setSheet, { cardX })} />
            <NumberInput label="Card Y" testId="ask-card-y" value={sheet.draft.cardY} onChange={(cardY) => patchDraft(setSheet, { cardY })} />
            <OptionalNumber label="Volume" hint="Blank uses the volume on Overlay → Audio." value={sheet.draft.volume} onChange={(volume) => patchDraft(setSheet, { volume })} />
            <OptionalNumber label="Loudness" hint="Blank uses the speech voice." value={sheet.draft.gainDb} onChange={(gainDb) => patchDraft(setSheet, { gainDb })} />

          </details>

          <details className="more-disclosure" data-testid="ask-sec-log">
            <summary>Log</summary>
            <CheckRow checked={sheet.draft.logEnabled} onChange={(checked) => patchDraft(setSheet, { logEnabled: checked })}>
              Keep a private daily log
            </CheckRow>
            <CheckRow checked={sheet.draft.captureEnabled} onChange={(checked) => patchDraft(setSheet, { captureEnabled: checked })}>
              Capture chat after each answer
            </CheckRow>
            <NumberInput label="Capture seconds" value={sheet.draft.captureSec} onChange={(captureSec) => patchDraft(setSheet, { captureSec })} />

          </details>

          <details className="more-disclosure" data-testid="ask-sec-limits">
            <summary>Limits</summary>
            <NumberInput label="Cooldown (seconds)" value={Math.round(sheet.draft.cooldownMs / 1000)} onChange={(seconds) => patchDraft(setSheet, { cooldownMs: seconds * 1000 })} />
            <NumberInput label="Per-person cooldown (seconds)" value={Math.round(sheet.draft.userCooldownMs / 1000)} onChange={(seconds) => patchDraft(setSheet, { userCooldownMs: seconds * 1000 })} />
            <NumberInput label="Waiting answers" value={sheet.draft.pendingCap} onChange={(pendingCap) => patchDraft(setSheet, { pendingCap })} />
            <NumberInput label="Max question length" value={sheet.draft.maxQuestionChars} onChange={(maxQuestionChars) => patchDraft(setSheet, { maxQuestionChars })} />
          </details>

          <button type="submit" className="primary" data-testid="ask-done" disabled={busy || locked}>Done</button>
        </form>
      )}
      {leave.dialog}
      {confirming && (
        <ConfirmDialog
          title={confirming.message}
          confirmLabel="Continue"
          danger
          onConfirm={() => {
            const yes = confirming.yes;
            setConfirming(null);
            yes();
          }}
          onCancel={() => setConfirming(null)}
        />
      )}
    </section>
  );
}

function BlockedNote({ shared, onOpen }: { shared: SharedBlockedWords | null; onOpen?: () => void }) {
  return (
    <section data-testid="ask-blocked-note">
      <p className="form-note">
        {shared ? blockedWordsNote("ask", shared.ask, shared.words.length) : "Blocked words are listed on Chat → Safety."}
      </p>
      <button type="button" className="text-button" data-testid="ask-open-safety-filters" onClick={() => onOpen?.()}>
        Open Chat → Safety
      </button>
    </section>
  );
}

interface Saved {
  screen: AskScreen;
  draft: AskProfile;
  personaId: string;
}

interface AskSnapshot {
  draft: AskProfile;
  facts: string;
  key: string;
  hook: string;
}

function emptySnapshot(): AskSnapshot {
  return { draft: newAskProfile("ask"), facts: "", key: "", hook: "" };
}

/** A copy, so later edits do not rewrite the saved snapshot. */
function snapshot(sheet: { draft: AskProfile; facts: string; key: string; hookSecret: string }): AskSnapshot {
  return {
    draft: copyProfile(sheet.draft),
    facts: sheet.facts,
    key: sheet.key,
    hook: sheet.hookSecret,
  };
}

/** The live sheet. Compared by value, so key order does not count as a change. */
function liveSnapshot(sheet: SheetState): AskSnapshot {
  return {
    draft: sheet.draft,
    facts: sheet.facts,
    key: sheet.key,
    hook: sheet.hookSecret,
  };
}

function copyProfile(profile: AskProfile): AskProfile {
  return JSON.parse(JSON.stringify(profile)) as AskProfile;
}

function patchDraft(setSheet: (update: (current: SheetState | null) => SheetState | null) => void, partial: Partial<AskProfile>): void {
  setSheet((current) => current ? { ...current, draft: { ...current.draft, ...partial } } : current);
}

function patchPersona(
  setSheet: (update: (current: SheetState | null) => SheetState | null) => void,
  personaId: string,
  partial: Partial<AskPersona>,
): void {
  setSheet((current) => {
    if (!current) return current;
    const personas = current.draft.personas.map((persona) => persona.id === personaId ? { ...persona, ...partial } : persona);
    return { ...current, draft: { ...current.draft, personas } };
  });
}

function blankCharacter(personas: readonly AskPersona[]): AskPersona {
  const seed = newAskPersona("character", "");
  return { ...seed, id: uniqueId(personas, "character"), name: "", prompt: "" };
}

function applyName(persona: AskPersona, name: string, others: readonly AskPersona[], fresh: boolean): AskPersona {
  if (!fresh) return { ...persona, name };
  return { ...persona, name, id: uniqueId(others, commandName(name) || "character") };
}

function uniqueId(personas: readonly { id: string }[], base: string): string {
  let id = base || "character";
  let n = 2;
  const taken = new Set(personas.map((persona) => persona.id));
  while (taken.has(id)) {
    id = `${base}${n}`.slice(0, 40);
    n += 1;
  }
  return id;
}

function movePersonas(personas: readonly AskPersona[], index: number, delta: number): AskPersona[] | null {
  const nextAt = index + delta;
  if (nextAt < 0 || nextAt >= personas.length) return null;
  const copy = [...personas];
  const item = copy[index];
  if (!item) return null;
  copy.splice(index, 1);
  copy.splice(nextAt, 0, item);
  return copy;
}

function voiceChoices(voices: readonly string[], speech: TtsPanel | null, current: string): string[] {
  const names = [...voices, ...(speech?.speakers ?? [])].map((voice) => voice.trim()).filter(Boolean);
  const unique = [...new Set(names)];
  if (current && !unique.includes(current)) unique.unshift(current);
  return unique;
}

function voiceLabel(persona: AskPersona): string {
  if (persona.voice.trim()) return persona.voice.trim();
  if (persona.voiceModel.trim()) return "Custom voice file";
  return "Same voice as Speech";
}

function CharacterList({
  view,
  busy,
  showCommand,
  onEdit,
  onMove,
}: {
  view: AskProfileView;
  busy: boolean;
  showCommand: boolean;
  onEdit: (personaId: string) => void;
  onMove: (index: number, delta: number) => void;
}) {
  const command = view.profile.command || "ask";
  return (
    <section>
      {showCommand && <h3>!{command}</h3>}
      <ul className="ask-characters" data-testid="ask-characters">
        {view.profile.personas.map((persona, index) => (
          <li key={persona.id}>
            <div>
              <strong>{persona.name || "Untitled"}</strong>
              {index === 0 && <div className="ask-first" data-testid="ask-first">Answers when no name is given</div>}
              <p className="form-note">!{command} {persona.name.trim().toLowerCase()}</p>
              <p className="form-note">{voiceLabel(persona)}</p>
            </div>
            <div className="ask-character-actions">
              <button type="button" className="ghost" aria-label={`Move ${persona.name || "character"} up`} disabled={busy || index === 0} onClick={() => onMove(index, -1)}>
                Move up
              </button>
              <button type="button" className="ghost" aria-label={`Move ${persona.name || "character"} down`} disabled={busy || index >= view.profile.personas.length - 1} onClick={() => onMove(index, 1)}>
                Move down
              </button>
              <button type="button" data-testid={`ask-edit-${persona.id}`} onClick={() => onEdit(persona.id)}>Edit</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AskCharacterVoice({
  persona,
  profileVoice,
  speech,
  busy,
  onChange,
  onSpeech,
  run,
}: {
  persona: AskPersona;
  /** The profile speaker, used when this character does not set one. */
  profileVoice: string;
  speech: TtsPanel | null;
  busy: boolean;
  onChange: (partial: Partial<AskPersona>) => void;
  onSpeech: (panel: TtsPanel) => void;
  run: (task: () => Promise<void>) => Promise<void>;
}) {
  if (!speech || speech.mode !== "builtin") return null;
  if (!allows(api()?.capabilities, "localTts")) return null;
  const runtime = speech.characters?.runtime;
  const voices = (speech.characters?.voices ?? []).filter((voice) => voice.status !== "missing");
  if (runtime?.unavailable) {
    return (
      <div className="sub-panel" data-testid="ask-character-voices">
        <h3>Character voices (experimental)</h3>
        <CheckRow
          id="ask-character-engine-enabled"
          testId="ask-character-engine-enabled"
          checked={speech.builtin.characterVoiceEngineEnabled !== false}
          disabled={busy}
          onChange={(on) => void run(async () => {
            const bridge = api();
            if (!bridge) return;
            onSpeech(await bridge.saveTtsSettings({ characterVoiceEngineEnabled: on }));
          })}
        >
          Character voice engine
        </CheckRow>
        <p className="form-note" data-testid="ask-character-gpu-note">{CHARACTER_GPU_NOTE}</p>
        <p className="form-note">{runtime.unavailable}</p>
      </div>
    );
  }
  const ready = characterEngineReady(runtime);
  const choice = resolveAskCharacterVoice(persona, speech.builtin);
  const inherited = persona.characterPitch == null;
  const lengthInherited = persona.characterLengthScale == null;
  const heardLengthScale = persona.characterLengthScale ?? speech.builtin.characterLengthScale ?? speech.builtin.lengthScale;
  const named = persona.characterVoice !== "" && persona.characterVoice !== ASK_CHARACTER_PLAIN;
  const present = voices.some((voice) => voice.id === persona.characterVoice);
  return (
    <div className="sub-panel" data-testid="ask-character-voices">
      <h3>Character voices (experimental)</h3>
      <CheckRow
        id="ask-character-engine-enabled"
        testId="ask-character-engine-enabled"
        checked={speech.builtin.characterVoiceEngineEnabled !== false}
        disabled={busy}
        onChange={(on) => void run(async () => {
          const bridge = api();
          if (!bridge) return;
          onSpeech(await bridge.saveTtsSettings({ characterVoiceEngineEnabled: on }));
        })}
      >
        Character voice engine
      </CheckRow>
      <p className="form-note" data-testid="ask-character-gpu-note">{CHARACTER_GPU_NOTE}</p>
      <CharacterVoicePicker
        label="Character voice"
        voices={voices}
        voiceId={persona.characterVoice}
        pitch={String(inherited ? speech.builtin.characterPitch : persona.characterPitch)}
        lengthScale={lengthInherited ? "" : String(persona.characterLengthScale)}
        lengthScalePlaceholder="Follow the Speech page"
        disabled={!ready}
        busy={busy}
        leading={[
          { value: "", label: "Same as Speech page" },
          { value: ASK_CHARACTER_PLAIN, label: "Plain voice" },
        ]}
        setupHint={ready ? "" : characterSetupBlocker(runtime)}
        loadHint={runtime?.installed && runtime.loadHint ? runtime.loadHint : ""}
        emptyNote={voices.length === 0 ? "No character voice files in this folder yet." : ""}
        rightsNote={CHARACTER_RIGHTS_NOTE}
        selectTestId="ask-character-voice"
        pitchTestId="ask-character-pitch"
        lengthScaleTestId="ask-character-length-scale"
        setupTestId="ask-character-setup"
        loadTestId="ask-character-load"
        rightsTestId="ask-character-rights"
        onVoice={(id) => onChange({ characterVoice: id })}
        onPitch={(value) => onChange({ characterPitch: Number(value) })}
        onLengthScale={(value) => onChange({ characterLengthScale: value.trim() === "" ? null : Number(value) })}
      />
      {inherited ? (
        <p className="form-note" data-testid="ask-character-pitch-follow">Pitch follows the Speech page.</p>
      ) : (
        <button type="button" className="text-button" data-testid="ask-character-pitch-reset" onClick={() => onChange({ characterPitch: null })}>
          Use the Speech page pitch
        </button>
      )}
      {lengthInherited ? (
        <p className="form-note" data-testid="ask-character-length-scale-follow">Length scale follows the Speech page.</p>
      ) : null}
      {named && !present ? <p className="form-note" data-testid="ask-character-missing">{CHARACTER_VOICE_MISSING_NOTE}</p> : null}
      {askNeedsBaseVoice(persona, profileVoice) ? (
        <div className="form-note" data-testid="ask-base-voice-prompt">
          <p>{ASK_BASE_VOICE_WARNING}</p>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              const field = document.querySelector<HTMLSelectElement>('[data-testid="ask-persona-voice"]');
              field?.focus();
              field?.scrollIntoView?.({ block: "center" });
            }}
          >
            Choose a base voice
          </button>
        </div>
      ) : null}
      {ready || choice.voiceId === "" ? (
        <button
          type="button"
          className="ghost"
          data-testid="ask-character-hear"
          disabled={busy}
          onClick={() => void run(async () => {
            const bridge = api();
            if (!bridge) return;
            const heard = resolveAskCharacterVoice(persona, speech.builtin);
            onSpeech(await bridge.characterVoice("preview", {
              voiceId: heard.voiceId,
              pitch: heard.pitch,
              lengthScale: heardLengthScale,
              voice: persona.voice,
              profileVoice,
              modelPath: persona.voiceModel,
            }));
          })}
        >
          Hear it
        </button>
      ) : null}
      {speech.characters?.lastNote ? <p className="form-note" data-testid="ask-character-note">{speech.characters.lastNote}</p> : null}
      {speech.characters?.lastDetail ? (
        <details className="more-disclosure" data-testid="ask-character-note-details">
          <summary>Error details</summary>
          <pre>{speech.characters.lastDetail}</pre>
        </details>
      ) : null}
    </div>
  );
}

function CharacterVoice({
  persona,
  voices,
  speech,
  busy,
  onChange,
  onSpeech,
  run,
}: {
  persona: AskPersona;
  voices: readonly string[];
  speech: TtsPanel | null;
  busy: boolean;
  onChange: (partial: Partial<AskPersona>) => void;
  onSpeech: (panel: TtsPanel) => void;
  run: (task: () => Promise<void>) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState("");
  const [quality, setQuality] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [picked, setPicked] = useState<{ id: string; path: string } | null>(null);
  const catalog = speech?.catalog ?? [];
  const { languages, qualities } = voiceCatalogFacets(catalog);
  const shown = filterVoiceCatalog(catalog, query, language, quality);

  async function library(op: string, id = ""): Promise<void> {
    const bridge = api();
    if (!bridge?.ttsLibrary) return;
    const panel = await bridge.ttsLibrary(op, id);
    onSpeech(panel);
    if (id) {
      // A downloaded voice is now on disk without touching the Speech model, so
      // take its path from the installed list rather than the saved Speech voice.
      const path = panel.library.installed.find((item) => item.id === id)?.path ?? "";
      if (path) setPicked({ id, path });
    }
  }

  return (
    <div>
      <label>
        Voice
        <span className="field-help">Same voice as Speech uses the voice already set on the Speech page.</span>
        <select
          data-testid="ask-persona-voice"
          value={persona.voice}
          onChange={(event) => {
            const voice = event.target.value;
            onChange(voice ? { voice } : { voice: "", voiceModel: "" });
          }}
        >
          <option value="">Same voice as Speech</option>
          {voices.map((voice) => <option key={voice} value={voice}>{voice}</option>)}
        </select>
      </label>
      <div className="form-actions">
        <button
          type="button"
          className="ghost"
          disabled={busy}
          onClick={() => {
            const next = !expanded;
            setExpanded(next);
            if (next && catalog.length === 0) void run(() => library("catalog"));
          }}
        >
          {expanded ? "Hide voices" : "Show voices"}
        </button>
      </div>
      {expanded && catalog.length > 0 && (
        <>
          <div className="custom-offset">
            <label>Search<input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
            <label>
              Language
              <select value={language} onChange={(event) => setLanguage(event.target.value)}>
                <option value="">All</option>
                {languages.map((code) => <option key={code} value={code}>{voiceLanguageName(catalog, code)}</option>)}
              </select>
            </label>
            <label>
              Quality
              <select value={quality} onChange={(event) => setQuality(event.target.value)}>
                <option value="">All</option>
                {qualities.map((level) => <option key={level} value={level}>{level}</option>)}
              </select>
            </label>
          </div>
          <ul className="tts-list">
            {shown.map((voice) => (
              <li key={voice.id}>
                <p className="tts-line">
                  <strong>{[voice.language, voice.quality].filter(Boolean).join(" · ")}</strong>
                  <span>{voice.name}{voice.speakers.length > 1 ? ` · ${voice.speakers.length} speakers` : ""}</span>
                </p>
                <div className="tts-actions">
                  <button type="button" className="ghost" disabled={busy} onClick={() => onChange({
                    voice: voice.speakers[0] ?? "",
                    voiceModel: picked?.id === voice.id ? picked.path : persona.voiceModel,
                  })}>
                    Use
                  </button>
                  <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => library("preview", voice.id))}>Preview</button>
                  <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => library("download-voice", voice.id))}>
                    Download
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {shown.length === 0 && <p className="form-note">No voices match that search.</p>}
        </>
      )}
      <details>
        <summary>Use a different voice file</summary>
        <PathField
          label="Voice file"
          kind="voice"
          value={persona.voiceModel}
          onChange={(voiceModel) => onChange({ voiceModel })}
        />
      </details>
      <p className="count">Preview plays a short sample. Download saves the voice on this computer. Each queued answer keeps the voice it was given.</p>
    </div>
  );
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

function NumberInput({ label, value, onChange, testId, disabled }: { label: string; value: number; onChange: (value: number) => void; testId?: string; disabled?: boolean }) {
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

function Lines({ label, value, onChange, testId }: { label: string; value: readonly string[]; onChange: (value: string[]) => void; testId?: string }) {
  return (
    <label>
      {label}
      <textarea data-testid={testId} rows={4} value={value.join("\n")} onChange={(event) => onChange(event.target.value.split("\n"))} />
    </label>
  );
}

function NullableLines({ label, value, onChange }: { label: string; value: readonly string[] | null; onChange: (value: string[] | null) => void }) {
  return (
    <label>
      {label}
      <textarea
        rows={3}
        placeholder="Blank uses the command"
        value={value ? value.join("\n") : ""}
        onChange={(event) => {
          const text = event.target.value;
          onChange(text.trim() ? text.split("\n") : null);
        }}
      />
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
