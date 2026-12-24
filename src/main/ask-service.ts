/**
 * Desk side of Ask. The gate decides. This file calls the provider once that
 * decision is accept, then hands speech and chat to the desk.
 * The API key lives in ask-keys.json. The webhook secret lives in ask-hooks.json.
 * Neither is written to ask.json, the screen, or the log.
 */

import fs from "node:fs";
import path from "node:path";
import {
  ASK_AGENT_LAPSE_MS,
  ASK_CHARACTER_PLAIN,
  ASK_FILE_VERSION,
  ASK_INTRO_HOLD_MS,
  applyProviderFailure,
  askLogLine,
  askPersona,
  askProviderLabel,
  buildSystemMessage,
  chatCompletionBody,
  chatCompletionUrl,
  classifyProviderResult,
  considerAsk,
  emptyAskMemory,
  emptyRecall,
  memorySlice,
  newAskProfile,
  normalizeAskFile,
  normalizeExternalAnswer,
  normalizeRecall,
  noteSpend,
  planFallbackChat,
  planOutput,
  readChatCompletion,
  refundAskUser,
  releaseAsk,
  resolveAskPersona,
  speakFreshMs,
  spendStatus,
  takeReady,
  type AskCharacterSetting,
  type AskChatLine,
  type AskExchange,
  type AskFile,
  type AskFileRead,
  type AskHistoryEntry,
  type AskMemory,
  type AskPending,
  type AskPersona,
  type AskReady,
  type AskProfile,
  type AskRecallFile,
  type AskSpeechPlan,
  type ProviderOutcome,
  type ProviderUsage,
} from "../shared/ask-ai";
import { readAskImport, type AskImportPreview } from "../shared/ask-import";
import { ASK_KEY_MISSING, ASK_KEY_REFUSED, ASK_REFUSAL, ASK_VOICE_MISSING, ASK_ACTIVITY_LIMIT, type AskActivityEntry, type AskImportView, type AskScreen } from "../shared/ask-desk";
import { CHARACTER_VOICE_MISSING_NOTE } from "../shared/character-voice";
import { ASK_AGENT_LAPSED_MESSAGE, type AskQuestionCard, type AskSeam } from "./ask-board";
import { askHistoryRecord, AskHistory, type AskHistoryAsk } from "./ask-history";
import { callAskWebhook, type AskWebhookCall, type AskWebhookResult } from "./ask-webhook";
import { ensurePrivateDir, readJson, tightenFile, writePrivateJson } from "../shared/private-file";
import { redact } from "../shared/redact";
import { jsonObject } from "../shared/record";

const LOG_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
const ECHO_MS = 120_000;

/**
 * The plain line a silent caller is refused with when its agent-backed
 * question lapses. It names the lapse, so a streamer measuring an agent
 * with `ask_test` can tell a slow agent from a failed one.
 */
export const ASK_AGENT_LAPSED_LINE = `No reply arrived within ${ASK_AGENT_LAPSE_MS / 1000} seconds of the question being offered, so the question lapsed.`;

/**
 * How a lapse is treated: exactly as a provider call that ran out of time
 * after its last try. The asker's cooldown is refunded, since no answer
 * reached them, and the profile's error answer is spoken when it has one.
 * The retries count is fixed at zero: a profile's own retries never
 * lengthen the lapse.
 */
const AGENT_LAPSE_OUTCOME: ProviderOutcome = classifyProviderResult({
  timedOut: true,
  status: null,
  refusal: false,
  attempt: 0,
  retries: 0,
});

/** The Ask log's names for the two events of a lapsed agent-backed question. */
const LOG_LAPSED = "lapsed";
const LOG_LATE_REPLY = "late-reply";

export interface AskClip extends AskCharacterSetting {
  platform: string;
  user: string;
  spoken: string;
  card: string;
  volume: number | null;
  gainDb: number | null;
  voice: string;
  /** Empty uses the Speech page model. */
  modelPath: string;
  cardX: number;
  cardY: number;
  /** Freshness deadline carried into the speech queue (04-M1). The queue drops the clip instead of speaking it after this time. */
  expiresAt?: number;
  /** Set on the answer's last clip only. The speech queue calls it when a clip is dropped as stale. */
  onExpired?: () => void;
  /** Set on the answer's last clip only. The conversion layer cannot speak it in that voice. */
  onCannotSpeak?: () => void | Promise<void>;
}

/** The Speech page's engine state, shared with Ask routing. */
export interface AskCharacterEngine {
  /** False only when the streamer switched the engine off. */
  enabled: () => boolean;
  /** The character voice this persona's answer would use. Empty is the plain voice. */
  voiceFor: (persona: AskPersona) => string;
}

/**
 * The one caller that wants an answer back without any output. `testText`
 * passes this through the same pipeline the window's test entry uses; the
 * answer path settles it instead of building a speech plan or posting.
 */
export interface AskSilentResult {
  resolve: (answer: string) => void;
  reject: (error: Error) => void;
}

export interface AskFetchResult {
  status: number | null;
  json: unknown;
  timedOut: boolean;
}

export interface AskServiceDeps {
  dir: string;
  now: () => number;
  random: () => number;
  live: () => Record<string, string>;
  blockedWords: () => readonly string[];
  voices: () => readonly string[];
  fetchCompletion: (input: { url: string; apiKey: string; body: Record<string, unknown>; timeoutMs: number }) => Promise<AskFetchResult>;
  speech: {
    speak: (clips: AskClip[], onDone: () => void) => void;
    /** Starts the helper while the answer is generated, when this character has a voice. */
    warmCharacterVoice?: (persona: AskPersona) => void;
  };
  /** Voice ids in the folder. Null means the list is unknown, so a missing file is not guessed. */
  characterVoices?: () => readonly string[] | null;
  /** The persistent character-voice engine switch and each persona's resolved voice. */
  characterEngine?: AskCharacterEngine;
  /** After ask.json is written. The desk stops the helper when nothing still uses a character voice. */
  onProfiles?: (profiles: readonly AskProfile[]) => void;
  chat: { post: (text: string, platform: string) => Promise<void> };
  conflicts: (command: string) => { hooks: string[]; actions: string[] };
  /**
   * The Ask board, which reaches the connected Ask sessions. The agent and
   * MCP answerers offer their questions through it. Absent in tests that
   * only exercise the built-in provider.
   */
  seam?: AskSeam;
  /** Webhook answerer. The default signs the body and reads JSON { answer }. */
  fetchWebhook?: (call: AskWebhookCall) => Promise<AskWebhookResult>;
}

const EMPTY_USAGE: ProviderUsage = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0 };

/** One Ask profile that can answer over chat completions, with its saved key read in the main process. */
export interface AskConnection {
  id: string;
  /**
   * The provider this connection talks to, for a feature that lists
   * connections: the preset's provider, else the host of the base URL, else
   * the chat command. Ask's own screen keeps showing the command.
   */
  label: string;
  model: string;
  /** The full chat-completions URL, resolved the way AskService resolves it. */
  endpoint: string;
  /** The key from ask-keys.json, or empty. Never leaves the main process. */
  apiKey: string;
}

/**
 * The Ask profiles Highlights may use. One reader keeps the ask.json and
 * ask-keys.json rules in the one place that already owns them; callers get
 * connections, never a second parser. Disabled profiles and the agent,
 * MCP, and webhook answerers are not connections.
 */
export function readAskConnections(dir: string): AskConnection[] {
  const read = normalizeAskFile(readJson(path.join(dir, "ask.json")));
  if (read.status !== "ready") return [];
  const keys = readSecretMap(path.join(dir, "ask-keys.json"), "keys");
  const connections: AskConnection[] = [];
  for (const profile of read.file.profiles) {
    if (!profile.enabled || profile.answerer !== "builtin") continue;
    connections.push({
      id: profile.id,
      label: askProviderLabel(profile) || profile.command || profile.id,
      model: profile.model,
      endpoint: chatCompletionUrl(profile),
      apiKey: keys[profile.id] ?? "",
    });
  }
  return connections;
}

interface PendingImport {
  preview: AskImportPreview;
  secret: string;
}

/** One POST. The key is a header. Failures return a status and do not include the key or the body. */
export async function fetchChatCompletion(input: {
  url: string;
  apiKey: string;
  body: Record<string, unknown>;
  timeoutMs: number;
}): Promise<AskFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, input.timeoutMs));
  try {
    const response = await fetch(input.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify(input.body),
      signal: controller.signal,
    });
    const json: unknown = await response.json().catch(() => null);
    return { status: response.status, json, timedOut: false };
  } catch {
    const timedOut = controller.signal.aborted;
    return { status: timedOut ? null : 0, json: null, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

export class AskService {
  private read: AskFileRead;
  private keys: Record<string, string>;
  private hooks: Record<string, string>;
  private memory: AskMemory = emptyAskMemory();
  private recall: AskRecallFile = emptyRecall();
  private statuses: Record<string, string> = {};
  private pending: PendingImport | null = null;
  private echoes: { text: string; until: number }[] = [];
  private captures: { profileId: string; until: number }[] = [];
  private busy = false;
  /** Questions whose intro already played, so the answer must not say it again. */
  private introAhead = new Set<string>();
  /** Held intro beats, by question id. Removed when the beat speaks or the question ends. */
  private introHolds = new Map<string, ReturnType<typeof setTimeout>>();
  private inflight = 0;
  private tail: Promise<void> = Promise.resolve();
  /** Bounded in-memory outcomes for the dashboard feed. Never written to disk; the history that is written is `history`. */
  private activity: AskActivityEntry[] = [];
  private activitySeq = 0;
  /** Every offered question and how it ended, on disk. Nothing here is on the path of an answer. */
  private readonly history: AskHistory;
  /**
   * How each finishing question ended, by question id, until `complete` has
   * run the answer path and writes it to the history. The first terminal path
   * to run sets it, so a failure that follows a success (the speech path
   * threw after the answer arrived) cannot write a second outcome.
   */
  private readonly settled = new Map<string, AskHistoryEntry>();

  constructor(private readonly deps: AskServiceDeps) {
    this.history = new AskHistory(deps.dir);
    this.read = normalizeAskFile(readJson(this.askPath()));
    this.recall = normalizeRecall(readJson(this.memoryPath()));
    this.keys = readSecretMap(this.keyPath(), "keys");
    this.hooks = readSecretMap(this.hookPath(), "secrets");
    this.sweepLogs();
  }

  screen(): AskScreen {
    const voices = this.deps.voices();
    const profiles = this.file().profiles.map((profile) => ({
      profile,
      keySaved: Boolean(this.keys[profile.id]),
      hookSaved: Boolean(this.hooks[profile.id]),
      voiceNote: voiceNoteFor(profile, voices, this.deps.characterVoices?.() ?? null),
      recall: {
        exchanges: this.recall.profiles[profile.id]?.exchanges.length ?? 0,
        facts: [...(this.recall.profiles[profile.id]?.facts ?? [])],
      },
      spend: spendStatus(profile, this.memory),
      status: this.statuses[profile.id] ?? "",
    }));
    return {
      profiles,
      voices: [...voices],
      message: this.read.status === "newer" ? this.read.message : "",
      missingFile: !fs.existsSync(this.askPath()),
      activity: [...this.activity].reverse(),
    };
  }

  owns(text: string, platform: AskChatLine["platform"]): boolean {
    if (this.read.status !== "ready") return false;
    const chat: AskChatLine = { platform, text, displayName: "", login: "", userId: "", roles: [], echo: false };
    return this.file().profiles.some((profile) => considerAsk(profile, chat, emptyAskMemory(), 0).type !== "ignore");
  }

  offer(chat: AskChatLine, options: { skipCommand?: boolean; personaId?: string; silent?: AskSilentResult } = {}): Promise<void> {
    const run = this.tail.then(() => this.begin(chat, options));
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Waits until queued gate work, including a provider result that already
   * arrived, has applied, and the history entry it ended with is saved.
   */
  flush(): Promise<void> {
    const wait = async (guard: number): Promise<void> => {
      const current = this.tail;
      await current;
      if (this.inflight > 0 && guard < 30) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await wait(guard + 1);
        return;
      }
      if (this.tail !== current && guard < 30) await wait(guard + 1);
    };
    return wait(0).then(() => this.history.saved());
  }

  /** The persistent history (#486), newest first, for the diagnostics export (#489). */
  recentHistory(limit?: number): AskHistoryEntry[] {
    return this.history.recent(limit);
  }

  create(): Promise<AskScreen> {
    let id = "ask";
    let n = 2;
    while (this.file().profiles.some((profile) => profile.id === id)) id = `ask${n++}`;
    return this.persist([...this.file().profiles, newAskProfile(id)]).then(() => this.screen());
  }

  /** Every profile uses this list. An empty list clears the old per-profile copies. */
  replaceBlockedWords(words: readonly string[]): Promise<void> {
    if (this.read.status !== "ready") return Promise.resolve();
    const profiles = this.file().profiles.map((profile) => ({ ...profile, blockedWords: [...words] }));
    const same = this.file().profiles.every((profile, index) => {
      const next = profiles[index]?.blockedWords ?? [];
      return profile.blockedWords.length === next.length && profile.blockedWords.every((word, wordIndex) => word === next[wordIndex]);
    });
    if (same) return Promise.resolve();
    return this.persist(profiles).then(() => undefined);
  }

  save(raw: unknown): Promise<AskScreen> {
    const normalized = normalizeAskFile({ v: ASK_FILE_VERSION, profiles: [raw] });
    if (normalized.status !== "ready") return Promise.reject(new Error(normalized.message));
    const profile = normalized.file.profiles[0];
    if (!profile) return Promise.reject(new Error("Type a command made of letters and numbers."));
    const profiles = this.file().profiles.some((item) => item.id === profile.id)
      ? this.file().profiles.map((item) => (item.id === profile.id ? profile : item))
      : [...this.file().profiles, profile];
    return this.persist(profiles).then(() => this.screen());
  }

  delete(id: string): Promise<AskScreen> {
    return this.persist(this.file().profiles.filter((profile) => profile.id !== id))
      .then(() => this.writeKey(id, ""))
      .then(() => this.writeHook(id, ""))
      .then(() => this.screen());
  }

  setKey(id: string, key: string): Promise<AskScreen> {
    if (!this.file().profiles.some((profile) => profile.id === id)) {
      return Promise.reject(new Error("Choose a profile first."));
    }
    return this.writeKey(id, key).then(() => this.screen());
  }

  /** Empty secret clears the saved secret. The secret is not returned. */
  setHook(id: string, secret: string): Promise<AskScreen> {
    if (!this.file().profiles.some((profile) => profile.id === id)) {
      return Promise.reject(new Error("Choose a profile first."));
    }
    return this.writeHook(id, secret).then(() => this.screen());
  }

  test(id: string, question: string, personaId = ""): Promise<AskScreen> {
    const profile = this.file().profiles.find((item) => item.id === id);
    if (!profile) return Promise.reject(new Error("Choose a profile first."));
    return this.offer({
      platform: "test",
      text: question,
      displayName: "Test",
      login: "test",
      userId: "test",
      roles: [],
      echo: false,
    }, { skipCommand: true, personaId }).then(() => this.flush()).then(() => this.screen());
  }

  /**
   * Run the same test entry in text only and answer with the profile's answer.
   * The pipeline is the ordinary one — profile, persona, memory, model call,
   * history, and log — and the platform is `test`, so nothing is posted. The
   * difference is the output decision: a silent call settles with the answer
   * before any speech plan is built, so no clip is generated, queued, or
   * spoken, whatever the profile's output mode. A question the gate skips or
   * a provider that fails settles as a rejection with the profile's own line.
   *
   * An agent-backed profile runs the same way (#581): its question is
   * offered to the connected Ask sessions under the same lapse rule, and no
   * intro is spoken while it waits. A streamer can time a real agent this
   * way before going live with it.
   */
  testText(id: string, question: string, personaId = ""): Promise<string> {
    const profile = this.file().profiles.find((item) => item.id === id);
    if (!profile) return Promise.reject(new Error("Choose a profile first."));
    const silent: AskSilentResult = { resolve: () => undefined, reject: () => undefined };
    const answer = new Promise<string>((resolve, reject) => {
      silent.resolve = resolve;
      silent.reject = reject;
    });
    // The answer can settle before `offer` and `flush` finish. Attach a handler
    // now so a skip or a provider failure is never an unhandled rejection; the
    // chain below still sees the same rejection.
    void answer.catch(() => undefined);
    return this.offer({
      platform: "test",
      text: question,
      displayName: "Test",
      login: "test",
      userId: "test",
      roles: [],
      echo: false,
    }, { skipCommand: true, personaId, silent }).then(() => this.flush()).then(() => answer);
  }

  importPreview(config: string, persona = ""): AskImportView {
    const read = readAskImport({ config, persona });
    this.pending = { preview: read.preview, secret: read.secret };
    const names = read.preview.found ? this.deps.conflicts(read.preview.hookCommand) : { hooks: [], actions: [] };
    return viewOf(read.preview, names);
  }

  importAccept(): Promise<AskScreen> {
    const pending = this.pending;
    if (!pending?.preview.found) return Promise.reject(new Error("That file has no askjeeves section."));
    const profile = pending.preview.profile;
    const profiles = this.file().profiles.filter((item) => item.id !== profile.id);
    profiles.push(profile);
    return this.persist(profiles)
      .then(() => (pending.secret ? this.writeKey(profile.id, pending.secret) : undefined))
      .then(() => {
        this.pending = null;
        return this.screen();
      });
  }

  importDiscard(): AskScreen {
    this.pending = null;
    return this.screen();
  }

  private file(): AskFile {
    return this.read.status === "ready" ? this.read.file : { v: ASK_FILE_VERSION, profiles: [] };
  }

  private askPath(): string {
    return path.join(this.deps.dir, "ask.json");
  }

  private keyPath(): string {
    return path.join(this.deps.dir, "ask-keys.json");
  }

  private hookPath(): string {
    return path.join(this.deps.dir, "ask-hooks.json");
  }

  private memoryPath(): string {
    return path.join(this.deps.dir, "ask-memory.json");
  }

  private logDir(): string {
    return path.join(this.deps.dir, "ask-logs");
  }

  private async persist(profiles: AskProfile[]): Promise<void> {
    if (this.read.status === "newer") throw new Error(this.read.message);
    const next = normalizeAskFile({ v: ASK_FILE_VERSION, profiles });
    if (next.status !== "ready") throw new Error(next.message);
    await this.enqueueWrite(() => writePrivateJson(this.askPath(), next.file));
    this.read = next;
    this.deps.onProfiles?.(next.file.profiles);
  }

  private async writeKey(id: string, key: string): Promise<void> {
    const keys = { ...this.keys };
    const trimmed = key.trim();
    if (trimmed) keys[id] = trimmed;
    else delete keys[id];
    await this.enqueueWrite(() => writePrivateJson(this.keyPath(), { v: 1, keys }));
    this.keys = keys;
    if (trimmed) this.statuses[id] = "";
  }

  private async writeHook(id: string, secret: string): Promise<void> {
    const secrets = { ...this.hooks };
    const trimmed = secret.trim();
    if (trimmed) secrets[id] = trimmed;
    else delete secrets[id];
    await this.enqueueWrite(() => writePrivateJson(this.hookPath(), { v: 1, secrets }));
    this.hooks = secrets;
  }

  private enqueueWrite(task: () => Promise<void>): Promise<void> {
    const run = this.tail.then(task, task);
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private begin(chat: AskChatLine, options: { skipCommand?: boolean; personaId?: string; silent?: AskSilentResult }): void {
    this.captureLine(chat);
    if (this.read.status !== "ready") {
      options.silent?.reject(new Error("Ask is not ready."));
      return;
    }
    const echoed = chat.echo || this.isEcho(chat.text);
    const line: AskChatLine = echoed ? { ...chat, echo: true } : chat;
    for (const profile of this.file().profiles) {
      const decision = considerAsk(profile, line, this.memory, this.deps.now(), {
        blockedWords: this.deps.blockedWords(),
        random: this.deps.random,
        skipCommand: options.skipCommand,
      });
      this.memory = decision.memory;
      if (decision.type === "ignore") continue;
      if (decision.type === "directory") {
        // A silent caller asked for one question, so the directory is not an
        // answer. It is a refusal, and it is not spoken.
        if (options.silent) {
          options.silent.reject(new Error("Type a question with the Ask command."));
          return;
        }
        this.replyHelp(profile, line, decision.speak);
        return;
      }
      if (decision.type === "skip") {
        this.writeLog(profile, line.platform, line.displayName, { result: decision.reason, question: line.text });
        this.skippedActivity(profile, line, decision.reason, decision.personaId);
        this.skipHistory(profile, line, decision.personaId);
        // The history and activity above are the same as the window's test
        // entry. Only the output differs: a silent skip is a rejection with a
        // plain line, and no canned response is spoken.
        if (options.silent) {
          options.silent.reject(new Error(skipAskMessage(decision.reason)));
          return;
        }
        if (decision.speak) this.speakCanned(profile, decision.speak, line.platform, decision.personaId);
        return;
      }
      // The silent entry never touches the voice engine: it builds no speech
      // plan, so there is nothing to warm and nothing to speak.
      if (!options.silent && profile.output !== "chat" && !this.answerEngineOff(profile, decision.pending)) {
        this.deps.speech.warmCharacterVoice?.(decision.persona);
      }
      void this.complete(profile, decision.pending, decision.question, this.deps.now(), options.silent);
      return;
    }
    options.silent?.reject(new Error("That Ask profile is not able to answer."));
  }

  private async complete(profile: AskProfile, pending: AskPending, question: string, started: number, silent?: AskSilentResult): Promise<void> {
    this.inflight += 1;
    try {
      await this.finish(profile, pending, question, started, silent);
    } catch {
      // `begin` fires this without awaiting it. A failure anywhere in the
      // finish path — including the now-async `pump()` a successful answer
      // ends in — must not surface as an unhandled rejection.
      silent?.reject(new Error("The Ask profile did not answer."));
    } finally {
      // A question that ended before its held intro spoke must not leave an
      // orphaned intro timer behind.
      this.cancelIntroHold(pending.id);
      // The history is written here, once per question, after the answer
      // path above has run: an answer is never held up for its own record.
      const outcome = this.settled.get(pending.id);
      this.settled.delete(pending.id);
      if (outcome) void this.history.record(outcome);
      this.inflight -= 1;
    }
  }

  private async finish(profile: AskProfile, pending: AskPending, question: string, started: number, silent?: AskSilentResult): Promise<void> {
    if (profile.answerer === "agent") {
      await this.answerFromAgent(profile, pending, question, started, silent);
      return;
    }
    if (profile.answerer === "mcp") {
      await this.answerFromSession(profile, pending, question, started, silent);
      return;
    }
    if (profile.answerer === "webhook") {
      await this.answerFromWebhook(profile, pending, question, started, silent);
      return;
    }
    const key = this.keys[profile.id] ?? "";
    const url = chatCompletionUrl(profile);
    if (!key.trim()) {
      await this.afterGate(() => this.fail(profile, pending, question, { retry: false, refundUser: true, speak: "none", status: "missing" }, started, false, silent));
      return;
    }
    if (!url) {
      const outcome = classifyProviderResult({
        timedOut: false,
        status: 0,
        refusal: false,
        attempt: profile.retries,
        retries: profile.retries,
      });
      await this.afterGate(() => this.fail(profile, pending, question, outcome, started, false, silent));
      return;
    }
    const persona = askPersona(profile, pending.personaId);
    const resolved = resolveAskPersona(profile, persona);
    const stored = this.recall.profiles[profile.id]?.exchanges ?? [];
    const recent = profile.memoryEnabled
      ? stored.filter((item) => item.personaId === persona.id).map((item) => item.answer)
      : (this.memory.recentAnswers[`${profile.id}:${persona.id}`] ?? []);
    const slice = profile.memoryEnabled
      ? memorySlice({
          exchanges: stored,
          facts: this.recall.profiles[profile.id]?.facts ?? [],
          personaId: persona.id,
          asker: pending.displayName,
          exchangeBudget: profile.memoryExchanges,
          factBudget: profile.memoryFacts,
          charBudget: profile.memoryChars,
        })
      : { text: "" };
    const system = buildSystemMessage({
      profile,
      persona,
      live: this.deps.live(),
      viewerName: pending.displayName,
      roll: this.deps.random(),
      variableRolls: persona.variables.map(() => this.deps.random()),
      jokeRoll: this.deps.random(),
      styleRoll: this.deps.random(),
      recentAnswers: recent,
      memoryText: slice.text,
    });
    const body = chatCompletionBody(profile, system, question, {
      model: resolved.model,
      temperature: resolved.temperature,
      viewerName: pending.displayName,
    });
    if (!silent) this.maybeSpeakIntro(profile, pending);
    let attempt = 0;
    try {
      for (;;) {
        const result = await this.deps.fetchCompletion({ url, apiKey: key, body, timeoutMs: profile.timeoutMs });
        const transport = result.timedOut || result.status === null || result.status === 0 || result.status >= 400;
        if (!transport) {
          const read = readChatCompletion(result.json, resolved.answerWords);
          if (read.refusal || !read.text) {
            const outcome: ProviderOutcome = read.refusal
              ? classifyProviderResult({ timedOut: false, status: result.status, refusal: true, attempt, retries: profile.retries })
              : { retry: false, refundUser: false, speak: "error", status: "" };
            await this.afterGate(() => this.fail(profile, pending, question, outcome, started, false, silent));
            return;
          }
          await this.afterGate(() => this.succeed(profile, pending, question, read.text, read.usage, started, silent));
          return;
        }
        const outcome = classifyProviderResult({
          timedOut: result.timedOut,
          status: result.status,
          refusal: false,
          attempt,
          retries: profile.retries,
        });
        if (outcome.retry) {
          attempt += 1;
          continue;
        }
        await this.afterGate(() => this.fail(profile, pending, question, outcome, started, result.timedOut, silent));
        return;
      }
    } catch {
      await this.afterGate(() => this.fail(profile, pending, question, {
        retry: false,
        refundUser: false,
        speak: "error",
        status: "",
      }, started, false, silent));
    }
  }

  private async answerFromSession(profile: AskProfile, pending: AskPending, question: string, started: number, silent?: AskSilentResult): Promise<void> {
    const seam = this.deps.seam;
    const card = questionCard(pending, question);
    if (!seam?.connected()) {
      await this.afterGate(() => this.fail(profile, pending, question, {
        retry: false,
        refundUser: true,
        speak: "error",
        status: "no-agent",
      }, started, false, silent));
      return;
    }
    if (!silent) this.maybeSpeakIntro(profile, pending);
    seam.offer(card);
    seam.notify(card);
    let attempt = 0;
    try {
      for (;;) {
        const text = await seam.wait(pending.id, profile.timeoutMs);
        if (text) {
          const answer = normalizeExternalAnswer(text, resolveAskPersona(profile, askPersona(profile, pending.personaId)).answerWords);
          await this.afterGate(() => this.succeed(profile, pending, question, answer, EMPTY_USAGE, started, silent));
          return;
        }
        const outcome = classifyProviderResult({
          timedOut: true,
          status: null,
          refusal: false,
          attempt,
          retries: profile.retries,
        });
        if (outcome.retry) {
          attempt += 1;
          continue;
        }
        seam.close(pending.id);
        // The seam answered nothing inside the profile's timeout, which is the timeout the history keeps.
        await this.afterGate(() => this.fail(profile, pending, question, outcome, started, true, silent));
        return;
      }
    } catch {
      seam.close(pending.id);
      await this.afterGate(() => this.fail(profile, pending, question, {
        retry: false,
        refundUser: false,
        speak: "error",
        status: "",
      }, started, false, silent));
    }
  }

  /**
   * The agent answerer (#581). The question is offered through the existing
   * Ask board to every connected Ask session at once, and the first reply
   * the board takes is the answer. Nothing here reads who is connected: a
   * question with no session connected is offered all the same and runs
   * down the same clock.
   *
   * The lapse clock is `ASK_AGENT_LAPSE_MS` from the offer. The rule is the
   * same in every ordering:
   *
   * - A reply the board takes before the lapse timer fires is the answer.
   * - When the timer fires, the question lapses. It is closed before
   *   anything else can run, so a reply the board has not taken by then is
   *   refused and can never be spoken, posted, or remembered. That reply
   *   is reported to `noteLateReply`, so its discard is in the log.
   * - Nothing lengthens the clock: not a profile's timeout or retries, and
   *   not a session that connects while the question waits.
   *
   * A reply that reaches the board after the lapse timer has fired loses,
   * even when both land in the same millisecond.
   */
  private async answerFromAgent(profile: AskProfile, pending: AskPending, question: string, started: number, silent?: AskSilentResult): Promise<void> {
    const seam = this.deps.seam;
    if (!seam) {
      // With no board there is nothing to offer to. That is a setup failure
      // and not a lapse: the question was never offered.
      await this.afterGate(() => this.fail(profile, pending, question, {
        retry: false,
        refundUser: true,
        speak: "error",
        status: "no-agent",
      }, started, false, silent));
      return;
    }
    const card = questionCard(pending, question);
    if (!silent) this.maybeSpeakIntro(profile, pending);
    // The lapse clock starts here, when the question is offered and pushed
    // to the sessions. It does not start when the question was asked in chat.
    const offeredAt = this.deps.now();
    seam.offer(card);
    seam.notify(card);
    let text: string | null;
    try {
      text = await seam.wait(pending.id, ASK_AGENT_LAPSE_MS);
    } catch {
      seam.close(pending.id);
      await this.afterGate(() => this.fail(profile, pending, question, {
        retry: false,
        refundUser: false,
        speak: "error",
        status: "",
      }, started, false, silent));
      return;
    }
    if (text) {
      const answer = normalizeExternalAnswer(text, resolveAskPersona(profile, askPersona(profile, pending.personaId)).answerWords);
      await this.afterGate(() => this.succeed(profile, pending, question, answer, EMPTY_USAGE, started, silent));
      return;
    }
    // The lapse timer fired. The question is closed on this line, before
    // any other work can run: nothing may be awaited between the timer
    // firing and this close, because a reply taken in that gap would be
    // an answer the lapse had already ended.
    seam.close(pending.id, {
      message: ASK_AGENT_LAPSED_MESSAGE,
      onDiscard: (reply) => this.noteLateReply(profile, pending, question, offeredAt, reply),
    });
    await this.afterGate(() => this.fail(profile, pending, question, AGENT_LAPSE_OUTCOME, started, true, silent, true));
  }

  /**
   * A reply that arrived after its question lapsed. The board refused it, so
   * it is nobody's answer and nothing is done with it. It is written to the
   * Ask log (when the profile keeps one) with the reply and how long after
   * the offer it arrived, so the discard can be seen and is never silent.
   */
  private noteLateReply(profile: AskProfile, pending: AskPending, question: string, offeredAt: number, reply: string): void {
    try {
      this.writeLog(profile, pending.platform, pending.displayName, {
        result: LOG_LATE_REPLY,
        question,
        answer: reply,
        latencyMs: Math.max(0, this.deps.now() - offeredAt),
      });
    } catch {
      // The record of a discard may not fail the reply it records.
    }
  }

  private async answerFromWebhook(profile: AskProfile, pending: AskPending, question: string, started: number, silent?: AskSilentResult): Promise<void> {
    const card = questionCard(pending, question);
    if (!profile.webhookWait) {
      await this.afterGate(() => this.fail(profile, pending, question, {
        retry: false,
        refundUser: true,
        speak: "error",
        status: "",
      }, started, false, silent));
      return;
    }
    if (!silent) this.maybeSpeakIntro(profile, pending);
    let attempt = 0;
    try {
      for (;;) {
        const result = await this.postWebhook(profile, card);
        if (result.answer) {
          const answer = normalizeExternalAnswer(result.answer, resolveAskPersona(profile, askPersona(profile, pending.personaId)).answerWords);
          await this.afterGate(() => this.succeed(profile, pending, question, answer, EMPTY_USAGE, started, silent));
          return;
        }
        const outcome = classifyProviderResult({
          timedOut: result.timedOut,
          status: result.status,
          refusal: false,
          attempt,
          retries: profile.retries,
        });
        if (outcome.retry) {
          attempt += 1;
          continue;
        }
        await this.afterGate(() => this.fail(profile, pending, question, outcome, started, result.timedOut, silent));
        return;
      }
    } catch {
      await this.afterGate(() => this.fail(profile, pending, question, {
        retry: false,
        refundUser: false,
        speak: "error",
        status: "",
      }, started, false, silent));
    }
  }

  private postWebhook(profile: AskProfile, card: AskQuestionCard): Promise<AskWebhookResult> {
    const send = this.deps.fetchWebhook ?? callAskWebhook;
    return send({
      url: profile.webhookUrl,
      secret: this.hooks[profile.id] ?? "",
      card,
      timeoutMs: profile.timeoutMs,
    });
  }

  private async succeed(profile: AskProfile, pending: AskPending, question: string, answer: string, usage: ProviderUsage, started: number, silent?: AskSilentResult): Promise<void> {
    const now = this.deps.now();
    // An answer from the agent answerer is the one outcome named `agent`;
    // every other answerer's is `answered`.
    this.settle(pending.id, () => askHistoryRecord({
      profile,
      ask: this.historyAsk(profile.id, pending),
      outcome: profile.answerer === "agent" ? "agent" : "answered",
      answer: this.scrub(profile.id, answer),
      at: now,
      started,
    }));
    const noted = noteSpend(this.memory, profile, usage);
    this.memory = noted.memory;
    const engineOff = silent ? false : this.answerEngineOff(profile, pending);
    const delivered = silent ? false : this.fallbackText(profile, pending, answer) !== "";
    // A silent call is text only: no speech plan, so no ready item is queued.
    // The pending question, the spend, the remembered exchange, and the
    // history are the same as the window's test entry.
    const released = releaseAsk(this.memory, profile, pending.id, answer, { delivered, textOnly: silent ? true : engineOff });
    this.memory = released.memory;
    this.statuses[profile.id] = "";
    if (profile.memoryEnabled) this.rememberExchange(profile, pending, answer);
    if (profile.captureEnabled && profile.captureSec > 0) {
      this.captures.push({ profileId: profile.id, until: this.deps.now() + profile.captureSec * 1000 });
    }
    const latencyMs = Math.max(0, this.deps.now() - started);
    this.writeLog(profile, pending.platform, pending.displayName, {
      result: released.speechFull ? "speech-full" : "answer",
      question,
      answer,
      latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      reasoningTokens: usage.reasoningTokens,
      cost: noted.cost,
    });
    if (silent) {
      // Every side effect above is the ordinary test entry's. This is the one
      // difference: the answer goes back to the caller instead of into a
      // speech plan, the overlay queue, or a chat post.
      silent.resolve(this.scrub(profile.id, answer));
      return;
    }
    if (released.speechFull) {
      this.cancelIntroHold(pending.id);
      this.introAhead.delete(pending.id);
      if (delivered) {
        // The cooldown was kept on the plan to post. If the post itself
        // fails, the answer never arrived, so refund it like the
        // not-delivered branch does.
        const posted = await this.postFallback(profile, pending, answer);
        if (!posted) this.memory = refundAskUser(this.memory, profile.id, pending.userKey);
        this.noteActivity(this.activityRow(profile, pending, posted ? "posted" : "rejected", "speech queue full"));
      } else {
        this.noteActivity(this.activityRow(profile, pending, "rejected", "speech queue full"));
      }
      return;
    }
    if (profile.output === "chat") {
      this.postPlan(profile, pending, answer);
      this.noteActivity(this.activityRow(profile, pending, "posted"));
      return;
    }
    if (engineOff) {
      // Off means no speech at all, intro included. Both keeps today's primary
      // chat copy; Out loud uses the same fallback post as a stale answer.
      this.cancelIntroHold(pending.id);
      this.introAhead.delete(pending.id);
      if (profile.output === "both") {
        this.postPlan(profile, pending, answer);
        this.noteActivity(this.activityRow(profile, pending, "posted", "engine off"));
        return;
      }
      const posted = await this.postFallback(profile, pending, answer);
      if (!posted) this.memory = refundAskUser(this.memory, profile.id, pending.userKey);
      this.noteActivity(this.activityRow(profile, pending, posted ? "posted" : "rejected", posted ? "engine off" : "no chat backup"));
      return;
    }
    // The answer may arrive inside the intro hold. Speak the held intro now so
    // it still covers the answer, then hand the answer to the speech queue.
    this.releaseIntroHold(profile, pending);
    this.noteActivity(this.activityRow(profile, pending, "spoken"));
    await this.pump();
  }

  /**
   * `timedOut` is true when the last attempt ran out of time. The failure
   * classification folds a timeout in with a 429 and a 5xx and keeps no mark
   * of it, so the history is told here: a timeout is its own outcome, and
   * every other failure, a missing key and a refused one included, is an error.
   *
   * `lapsed` is set by the agent answerer's lapse alone (#581). The history
   * outcome is the same `timeout`; what changes is that the log and the
   * activity feed name the lapse rather than a provider error, and a silent
   * caller is told the question lapsed rather than handed the profile's
   * error line.
   */
  private fail(
    profile: AskProfile,
    pending: AskPending,
    question: string,
    outcome: ProviderOutcome,
    started: number,
    timedOut = false,
    silent?: AskSilentResult,
    lapsed = false,
  ): void {
    const now = this.deps.now();
    this.settle(pending.id, () => askHistoryRecord({
      profile,
      ask: this.historyAsk(profile.id, pending),
      outcome: timedOut ? "timeout" : "error",
      at: now,
      started,
    }));
    this.cancelIntroHold(pending.id);
    this.introAhead.delete(pending.id);
    const applied = applyProviderFailure(this.memory, profile, pending.id, outcome);
    this.memory = applied.memory;
    if (outcome.status === "missing") this.statuses[profile.id] = ASK_KEY_MISSING;
    else if (outcome.status === "auth") this.statuses[profile.id] = ASK_KEY_REFUSED;
    else if (outcome.status === "refusal") this.statuses[profile.id] = ASK_REFUSAL;
    if (applied.speak && !silent) this.speakCanned(profile, applied.speak, pending.platform, pending.personaId);
    this.writeLog(profile, pending.platform, pending.displayName, {
      result: lapsed
        ? LOG_LAPSED
        : outcome.status === "missing" ? "missing"
          : outcome.status === "auth" ? "auth"
            : outcome.status === "refusal" ? "refusal"
              : outcome.status === "no-agent" ? "no-agent"
                : "error",
      question,
      latencyMs: Math.max(0, this.deps.now() - started),
    });
    this.noteActivity(this.activityRow(profile, { ...pending, question }, "rejected", lapsed ? LOG_LAPSED : outcome.status || "error"));
    if (silent) {
      const line = lapsed
        ? ASK_AGENT_LAPSED_LINE
        : applied.speak
          || (outcome.status === "missing" ? ASK_KEY_MISSING
            : outcome.status === "auth" ? ASK_KEY_REFUSED
              : outcome.status === "refusal" ? ASK_REFUSAL
                : outcome.status === "no-agent" ? "No assistant is connected to answer that question."
                  : "The Ask profile did not answer.");
      silent.reject(new Error(line));
    }
  }

  private postPlan(profile: AskProfile, pending: AskPending, answer: string): void {
    const plan = planOutput(profile, this.planInput(profile, pending, answer));
    if (!plan.chat?.post || !plan.chat.text) return;
    this.rememberEcho(plan.chat.text);
    void this.deps.chat.post(plan.chat.text, pending.platform).catch(() => undefined);
  }

  /** True when this answer's persona would use a character voice. */
  private answerUsesCharacterVoice(pending: AskPending, profile: AskProfile): boolean {
    const persona = askPersona(profile, pending.personaId);
    const voice = this.deps.characterEngine?.voiceFor(persona);
    if (voice !== undefined) return voice.trim() !== "";
    return persona.characterVoice !== "" && persona.characterVoice !== ASK_CHARACTER_PLAIN;
  }

  /** True when the persona needs the engine and the saved switch is off. */
  private answerEngineOff(profile: AskProfile, pending: AskPending): boolean {
    if (this.deps.characterEngine?.enabled() !== false) return false;
    return this.answerUsesCharacterVoice(pending, profile);
  }

  /** Chat text for an answer that cannot be spoken. Empty means nothing will be sent. */
  private fallbackText(profile: AskProfile, pending: AskPending, answer: string): string {
    // In Out loud mode the chat copy exists only as the backup, so the
    // profile's switch can silence it. In chat and Both the chat copy is the
    // primary output, so the switch never gates it.
    if (profile.output === "audio" && !profile.chatBackup) return "";
    const chat = planFallbackChat(profile, this.planInput(profile, pending, answer));
    return chat?.post && chat.text ? chat.text : "";
  }

  /** Posts an answer that cannot be spoken fresh. False means nothing was sent, or the post failed. */
  private async postFallback(profile: AskProfile, pending: AskPending, answer: string): Promise<boolean> {
    const text = this.fallbackText(profile, pending, answer);
    if (!text) return false;
    this.rememberEcho(text);
    try {
      await this.deps.chat.post(text, pending.platform);
      return true;
    } catch {
      return false;
    }
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    const next = [...this.memory.ready].sort((a, b) => a.at - b.at)[0];
    if (!next) return;
    const profile = this.file().profiles.find((item) => item.id === next.profileId);
    const taken = takeReady(this.memory, next.profileId);
    this.memory = taken.memory;
    const item = taken.item;
    if (!item || !profile) return;
    if (this.deps.now() - item.at > speakFreshMs(profile)) {
      await this.expireAnswer(profile, item);
      await this.pump();
      return;
    }
    const plan = planOutput(profile, this.planInput(profile, item, item.answer));
    if (plan.chat?.post && plan.chat.text) {
      this.rememberEcho(plan.chat.text);
      void this.deps.chat.post(plan.chat.text, item.platform).catch(() => undefined);
    }
    if (!plan.speech) {
      this.cancelIntroHold(item.id);
      this.introAhead.delete(item.id);
      return;
    }
    // Any intro hold belongs to a question that just became ready, so this
    // pump either spoke it already or is about to include it with the answer.
    this.cancelIntroHold(item.id);
    const clips = clipsFor(plan.speech, item.platform, this.introAhead.delete(item.id));
    if (clips.length === 0) return;
    // The handoff check above is not the last word (04-M1): the shared speech
    // queue can hold these clips behind alerts and other lines for minutes.
    // Every clip carries the same deadline, and the last clip carries the way
    // back, so a clip dropped as stale at dequeue lands in expireAnswer.
    const expiresAt = item.at + speakFreshMs(profile);
    clips.forEach((clip, index) => {
      clip.expiresAt = expiresAt;
      if (index === clips.length - 1) {
        clip.onExpired = () => {
          void this.afterGate(() => this.expireAnswer(profile, item)).catch(() => undefined);
        };
        // A too-slow or breaker-paused conversion is delivered the same way
        // as a stale answer: the full answer goes to chat, never the plain voice.
        clip.onCannotSpeak = () => this.afterGate(() => this.expireAnswer(profile, item)).catch(() => undefined);
      }
    });
    this.busy = true;
    this.deps.speech.speak(clips, () => {
      this.busy = false;
      this.pumpSoon();
    });
  }

  /**
   * An answer that can no longer be spoken fresh is posted to chat as text
   * instead, unless the Out loud profile has its chat backup off (then it is
   * dropped). The asker's cooldown is kept when that post goes out, and
   * refunded when there is no text to post — the same delivered rule the
   * speech-full fallback uses. Runs for a stale answer found at handoff and
   * for one the speech queue drops at dequeue.
   */
  private async expireAnswer(profile: AskProfile, item: AskReady): Promise<void> {
    this.cancelIntroHold(item.id);
    this.introAhead.delete(item.id);
    // Await the post: postFallback becomes async once the delivered-rule
    // fix lands, and the refund below must follow the observed delivery,
    // not a promise's truthiness (a promise is always truthy, so testing
    // it synchronously would never refund). Promise.resolve flattens
    // either shape — the current synchronous boolean or the coming
    // Promise<boolean> — so this is correct against both, and it keeps
    // the await-thenable lint quiet on the synchronous shape.
    // Deliberate: the FULL answer is posted as text even when an early
    // clip was already spoken — an answer that cannot be spoken fresh is
    // delivered whole in chat, matching the #285 fallback rule.
    const delivered = await Promise.resolve(this.postFallback(profile, item, item.answer));
    if (!delivered) {
      this.memory = refundAskUser(this.memory, profile.id, item.userKey);
    }
    this.noteActivity(this.activityRow(
      profile,
      { id: item.id, question: item.question, personaName: item.personaName },
      delivered ? "posted" : "rejected",
      delivered ? "chat backup" : "no chat backup",
    ));
  }

  private pumpSoon(): void {
    // Fire-and-forget from the speech callbacks. The tail's rejection
    // handler is the catch: a rejecting async pump is swallowed here so
    // it cannot become an unhandled rejection, and later gate work
    // chained on the tail still runs.
    const run = this.tail.then(() => this.pump());
    this.tail = run.then(() => undefined, () => undefined);
  }

  private afterGate(task: () => void | Promise<void>): Promise<void> {
    const run = this.tail.then(() => task());
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  private speakCanned(profile: AskProfile, text: string, platform: string, personaId?: string): void {
    const spoken = text.trim();
    if (!spoken) return;
    const persona = askPersona(profile, personaId);
    const resolved = resolveAskPersona(profile, persona);
    this.deps.speech.speak([{
      platform,
      user: persona.name,
      spoken,
      card: spoken,
      volume: profile.volume,
      gainDb: profile.gainDb,
      voice: resolved.voice,
      modelPath: resolved.voiceModel,
      cardX: profile.cardX,
      cardY: profile.cardY,
      characterVoice: resolved.characterVoice,
      characterPitch: resolved.characterPitch,
      characterLengthScale: resolved.characterLengthScale,
    }], () => undefined);
  }

  /**
   * Holds the question readout briefly when the speech queue is idle, so it
   * runs straight into the answer instead of leaving dead air in between.
   * The intro fires at ASK_INTRO_HOLD_MS or when the answer is ready,
   * whichever comes first. A busy or queued answer keeps the intro for later.
   */
  private maybeSpeakIntro(profile: AskProfile, pending: AskPending): void {
    if (profile.output === "chat") return;
    if (this.answerEngineOff(profile, pending)) return;
    if (this.busy || this.memory.ready.length > 0 || this.introAhead.size > 0 || this.introHolds.size > 0) return;
    const speech = planOutput(profile, this.planInput(profile, pending, "")).speech;
    const intro = speech?.intro.trim() ?? "";
    if (!speech || !intro) return;
    const timer = setTimeout(() => {
      this.introHolds.delete(pending.id);
      this.speakIntro(speech, pending);
    }, ASK_INTRO_HOLD_MS);
    // A short intro beat should not keep the app alive by itself.
    timer.unref();
    this.introHolds.set(pending.id, timer);
  }

  /** The answer arrived inside the hold: speak the held intro now, before the answer. */
  private releaseIntroHold(profile: AskProfile, pending: AskPending): void {
    if (!this.introHolds.has(pending.id)) return;
    this.cancelIntroHold(pending.id);
    const speech = planOutput(profile, this.planInput(profile, pending, "")).speech;
    if (!speech) return;
    this.speakIntro(speech, pending);
  }

  private speakIntro(speech: AskSpeechPlan, pending: AskPending): void {
    const intro = speech.intro.trim();
    if (!intro) return;
    this.introAhead.add(pending.id);
    this.busy = true;
    this.deps.speech.speak([{
      platform: pending.platform,
      user: speech.cardName,
      spoken: intro,
      card: speech.cardQuestion,
      volume: speech.volume,
      gainDb: speech.gainDb,
      voice: speech.voice,
      modelPath: speech.modelPath,
      cardX: speech.cardX,
      cardY: speech.cardY,
      characterVoice: speech.characterVoice,
      characterPitch: speech.characterPitch,
      characterLengthScale: speech.characterLengthScale,
    }], () => {
      this.busy = false;
      this.pumpSoon();
    });
  }

  private cancelIntroHold(id: string): void {
    const timer = this.introHolds.get(id);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.introHolds.delete(id);
  }

  private planInput(profile: AskProfile, pending: AskPending, answer: string) {
    const persona = askPersona(profile, pending.personaId);
    const resolved = resolveAskPersona(profile, persona);
    return {
      displayName: pending.displayName,
      question: pending.question,
      answer,
      platform: pending.platform,
      personaName: persona.name,
      voice: resolved.voice,
      modelPath: resolved.voiceModel,
      characterVoice: resolved.characterVoice,
      characterPitch: resolved.characterPitch,
      characterLengthScale: resolved.characterLengthScale,
    };
  }

  /** Add or replace one feed row. The ring keeps only the newest outcomes. */
  private noteActivity(entry: AskActivityEntry): void {
    const index = this.activity.findIndex((item) => item.id === entry.id);
    if (index >= 0) {
      this.activity[index] = entry;
      return;
    }
    this.activity.push(entry);
    if (this.activity.length > ASK_ACTIVITY_LIMIT) {
      this.activity.splice(0, this.activity.length - ASK_ACTIVITY_LIMIT);
    }
  }

  private activityRow(
    profile: AskProfile,
    pending: Pick<AskPending, "id" | "question" | "personaName">,
    outcome: AskActivityEntry["outcome"],
    reason = "",
  ): AskActivityEntry {
    return {
      id: pending.id,
      at: this.deps.now(),
      question: this.scrub(profile.id, pending.question),
      persona: pending.personaName,
      outcome,
      reason,
    };
  }

  private skippedActivity(profile: AskProfile, line: AskChatLine, reason: string, personaId?: string): void {
    const persona = askPersona(profile, personaId);
    this.noteActivity({
      id: `skip:${profile.id}:${this.activitySeq++}`,
      at: this.deps.now(),
      question: this.scrub(profile.id, line.text),
      persona: persona.name,
      outcome: "rejected",
      reason,
    });
  }

  /**
   * Keeps how a question ended until `complete` has run the answer path and
   * writes it to the history. The first ending stands: one that follows is a
   * failure behind a successful answer, not the outcome of the question.
   */
  private settle(id: string, build: () => AskHistoryEntry): void {
    if (this.settled.has(id)) return;
    try {
      this.settled.set(id, build());
    } catch {
      // The history records an ask. It is never a part of it.
    }
  }

  /** A skipped question: the line the gate saw, which never reached a provider, so it has no answer and took no time. */
  private skipHistory(profile: AskProfile, line: AskChatLine, personaId?: string): void {
    try {
      const now = this.deps.now();
      void this.history.record(askHistoryRecord({
        profile,
        ask: this.historyAsk(profile.id, {
          question: line.text,
          displayName: line.displayName.trim() || line.login.trim() || "someone",
          platform: line.platform,
          personaName: askPersona(profile, personaId).name,
          personaId,
        }),
        outcome: "skipped",
        at: now,
        started: now,
      }));
    } catch {
      // The history records an ask. It is never a part of it.
    }
  }

  /** The ask as the history keeps it. The profile's own saved key and hook secret come out of the text, as they do for the log. */
  private historyAsk(profileId: string, ask: AskHistoryAsk): AskHistoryAsk {
    return {
      question: this.scrub(profileId, ask.question),
      displayName: this.scrub(profileId, ask.displayName),
      platform: ask.platform,
      personaName: ask.personaName,
      personaId: ask.personaId,
    };
  }

  private replyHelp(profile: AskProfile, chat: AskChatLine, text: string): void {
    const spoken = text.trim();
    if (!spoken) return;
    if (profile.output !== "audio" && chat.platform !== "test") {
      this.rememberEcho(spoken);
      void this.deps.chat.post(spoken, chat.platform).catch(() => undefined);
    }
    if (profile.output === "chat") return;
    this.speakCanned(profile, spoken, chat.platform);
  }

  private rememberExchange(profile: AskProfile, pending: AskPending, answer: string): void {
    const current = this.recall.profiles[profile.id] ?? { exchanges: [], facts: [] };
    const exchange: AskExchange = {
      at: pending.at,
      asker: pending.displayName,
      personaId: pending.personaId,
      personaName: pending.personaName,
      question: pending.question,
      answer,
    };
    const exchanges = [...current.exchanges, exchange].slice(-100);
    this.recall = { v: 1, profiles: { ...this.recall.profiles, [profile.id]: { ...current, exchanges } } };
    void this.writeRecall();
  }

  clearMemory(id: string): Promise<AskScreen> {
    if (!this.file().profiles.some((profile) => profile.id === id)) return Promise.reject(new Error("Choose a profile first."));
    const profiles = { ...this.recall.profiles };
    profiles[id] = { exchanges: [], facts: [] };
    this.recall = { v: 1, profiles };
    return this.writeRecall().then(() => this.screen());
  }

  saveFacts(id: string, facts: unknown): Promise<AskScreen> {
    if (!this.file().profiles.some((profile) => profile.id === id)) return Promise.reject(new Error("Choose a profile first."));
    const lines = Array.isArray(facts) ? facts.filter((item): item is string => typeof item === "string") : [];
    const current = this.recall.profiles[id] ?? { exchanges: [], facts: [] };
    const next = normalizeRecall({ v: 1, profiles: { [id]: { ...current, facts: lines } } });
    this.recall = { v: 1, profiles: { ...this.recall.profiles, [id]: next.profiles[id] ?? { exchanges: current.exchanges, facts: [] } } };
    return this.writeRecall().then(() => this.screen());
  }

  private writeRecall(): Promise<void> {
    return this.enqueueWrite(() => writePrivateJson(this.memoryPath(), this.recall));
  }

  private rememberEcho(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const now = this.deps.now();
    this.echoes = this.echoes.filter((item) => item.until > now);
    this.echoes.push({ text: trimmed, until: now + ECHO_MS });
    if (this.echoes.length > 40) this.echoes.splice(0, this.echoes.length - 40);
  }

  private isEcho(text: string): boolean {
    const trimmed = text.trim();
    const now = this.deps.now();
    this.echoes = this.echoes.filter((item) => item.until > now);
    return this.echoes.some((item) => item.text === trimmed);
  }

  private captureLine(chat: AskChatLine): void {
    if (chat.echo || chat.platform === "test") return;
    const now = this.deps.now();
    this.captures = this.captures.filter((item) => item.until > now);
    for (const window of this.captures) {
      const profile = this.file().profiles.find((item) => item.id === window.profileId);
      if (!profile?.captureEnabled) continue;
      this.append("capture", {
        time: new Date(now).toISOString(),
        profileId: profile.id,
        displayName: redact(this.scrub(profile.id, chat.displayName)).slice(0, 40),
        text: redact(this.scrub(profile.id, chat.text)),
      });
    }
  }

  private writeLog(profile: AskProfile, platform: string, displayName: string, record: {
    result: string;
    question?: string;
    answer?: string;
    latencyMs?: number;
    promptTokens?: number;
    completionTokens?: number;
    reasoningTokens?: number;
    cost?: number | null;
  }): void {
    if (!profile.logEnabled) return;
    const line = askLogLine({
      time: new Date(this.deps.now()).toISOString(),
      profileId: profile.id,
      platform,
      displayName,
      result: record.result,
      latencyMs: record.latencyMs,
      promptTokens: record.promptTokens,
      completionTokens: record.completionTokens,
      reasoningTokens: record.reasoningTokens,
      cost: record.cost,
      question: record.question === undefined ? undefined : this.scrub(profile.id, record.question),
      answer: record.answer === undefined ? undefined : this.scrub(profile.id, record.answer),
    });
    this.append("log", line);
  }

  private append(kind: "log" | "capture", line: string | Record<string, unknown>): void {
    const text = typeof line === "string" ? line : JSON.stringify(line);
    const dir = this.logDir();
    ensurePrivateDir(dir);
    this.sweepLogs();
    const day = new Date(this.deps.now()).toISOString().slice(0, 10);
    const name = kind === "capture" ? `capture-${day}.jsonl` : `${day}.jsonl`;
    const file = path.join(dir, name);
    fs.appendFileSync(file, `${text}\n`, { encoding: "utf8", mode: 0o600 });
    tightenFile(file);
  }

  private scrub(profileId: string, text: string): string {
    let out = text;
    for (const secret of [this.keys[profileId] ?? "", this.hooks[profileId] ?? ""]) {
      if (secret.length < 8 || !out.includes(secret)) continue;
      out = out.split(secret).join("[redacted]");
    }
    return out;
  }
  private sweepLogs(): void {
    const dir = this.logDir();
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    const now = this.deps.now();
    for (const name of names) {
      const match = /^(?:capture-)?(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name);
      if (!match?.[1]) continue;
      const at = Date.parse(`${match[1]}T00:00:00.000Z`);
      if (Number.isNaN(at)) continue;
      if (now - at > LOG_KEEP_MS) fs.rmSync(path.join(dir, name), { force: true });
    }
  }
}

function clipsFor(plan: AskSpeechPlan, platform: string, skipIntro: boolean): AskClip[] {
  const card = plan.cardAnswer ? `${plan.cardQuestion} ${plan.cardAnswer}` : plan.cardQuestion;
  const lines = skipIntro ? [plan.answer] : [plan.intro, plan.answer];
  return lines.map((spoken) => spoken.trim()).filter(Boolean).map((spoken) => ({
    platform,
    user: plan.cardName,
    spoken,
    card,
    volume: plan.volume,
    gainDb: plan.gainDb,
    voice: plan.voice,
    modelPath: plan.modelPath,
    cardX: plan.cardX,
    cardY: plan.cardY,
    characterVoice: plan.characterVoice,
    characterPitch: plan.characterPitch,
    characterLengthScale: plan.characterLengthScale,
  }));
}

function voiceNoteFor(profile: AskProfile, voices: readonly string[], characterIds: readonly string[] | null): string {
  const parts: string[] = [];
  if (characterIds) {
    const missing = profile.personas.some((persona) => {
      const id = persona.characterVoice;
      return id !== "" && id !== ASK_CHARACTER_PLAIN && !characterIds.includes(id);
    });
    if (missing) parts.push(CHARACTER_VOICE_MISSING_NOTE);
  }
  const resolved = resolveAskPersona(profile, askPersona(profile));
  if (resolved.voice && !resolved.voiceModel && !voices.includes(resolved.voice)) parts.push(ASK_VOICE_MISSING);
  return parts.join(" ");
}

function viewOf(preview: AskImportPreview, names: { hooks: string[]; actions: string[] }): AskImportView {
  return {
    found: preview.found,
    command: preview.profile.command,
    unknownKeys: preview.unknownKeys,
    secretPresent: preview.secretPresent,
    optInWasOn: preview.optInWasOn,
    hookCommand: preview.hookCommand,
    personaFile: preview.personaFile,
    hooks: names.hooks,
    actions: names.actions,
  };
}

function readSecretMap(file: string, field: "keys" | "secrets"): Record<string, string> {
  const row = jsonObject(readJson(file));
  const keys = jsonObject(row?.[field]);
  if (!keys) return {};
  const out: Record<string, string> = {};
  for (const [id, value] of Object.entries(keys)) {
    if (typeof value === "string" && value.trim()) out[id] = value;
  }
  return out;
}

function questionCard(pending: AskPending, question: string): AskQuestionCard {
  return {
    questionId: pending.id,
    displayName: pending.displayName,
    platform: pending.platform,
    question,
    persona: pending.personaName,
  };
}

/** The plain line a silent test answers when the gate skips its question. Nothing is spoken. */
function skipAskMessage(reason: string): string {
  switch (reason) {
    case "empty":
      return "Type a question first.";
    case "too-long":
      return "That question is longer than this Ask profile accepts.";
    case "queue-full":
      return "That Ask profile already has as many questions waiting as it can take.";
    case "cooldown":
    case "user-cooldown":
      return "That Ask profile is cooling down. Try again in a moment.";
    case "audience":
      return "That Ask profile does not answer for this audience.";
    case "prefilter":
      return "That question matched the profile's filters.";
    case "blocked":
      return "That question contains a word the profile blocks.";
    case "spend":
      return "That Ask profile has reached its spending warning.";
    default:
      return "The question was skipped.";
  }
}
