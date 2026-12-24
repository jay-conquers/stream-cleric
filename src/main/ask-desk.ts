/**
 * Desk wiring for Ask. The provider and the saved file stay in AskService.
 * This file decides which chat line is a command, checks bot hooks and action
 * rules for the same command, and hands speech and chat back to the desk.
 */

import { ASK_CHARACTER_PLAIN, resolveAskCharacterVoice, type AskCharacterSetting, type AskChatLine, type AskHistoryEntry } from "../shared/ask-ai";
import { normalizeCharacterVoiceId } from "../shared/character-voice";
import type { ActionSayPlatform } from "../shared/action-say";
import type { AskImportView, AskScreen } from "../shared/ask-desk";
import type { ConfigGuard } from "../shared/config-guard";
import { redactError } from "../shared/redact";
import type { ChatMessage } from "../shared/types";
import { readActionsDisk } from "./actions/file";
import type { AskSeam } from "./ask-board";
import { AskService, fetchChatCompletion, type AskClip } from "./ask-service";
import type { Logger } from "./logger";

interface AskOverlay {
  liveValues(): Partial<Record<string, string>>;
  readTts(): { blockedWords: readonly string[]; characterVoice: string; characterPitch: number; characterVoiceEngineEnabled: boolean };
  ttsSpeakers(): readonly string[];
  speakAsk(clips: AskClip[], onDone: () => void): void;
  characterVoiceIds(): readonly string[];
  warmAskCharacter(persona: AskCharacterSetting): void;
  stopCharacterEngineIfIdle(): void;
}

interface AskBot {
  snapshot(): {
    botLogin: string | null;
    filters: { blacklist: readonly { word: string }[] };
    hooks: readonly { trigger: string; name: string }[];
  };
}

export interface AskDeskDeps {
  configDir: () => string;
  files: () => ConfigGuard;
  chat: () => AskOverlay | null;
  bot: () => AskBot | null;
  post: (text: string, platform: ActionSayPlatform) => Promise<void>;
  log: Pick<Logger, "error">;
  seam: AskSeam;
  /** Fold a just-saved Ask list into the shared blocked words. */
  resync?: () => Promise<void>;
}

export class AskDesk {
  private service: AskService | null = null;
  /** After the shared list is loaded, Ask uses that list instead of the old union. */
  private migrated = false;
  private projectedAsk: readonly string[] = [];

  constructor(private readonly deps: AskDeskDeps) {}

  /** Remember the Ask switch and copy the list onto every profile. */
  projectBlockedWords(words: readonly string[]): Promise<void> {
    this.migrated = true;
    this.projectedAsk = [...words];
    return this.ask().replaceBlockedWords(words);
  }

  screen(): AskScreen {
    return this.ask().screen();
  }

  create(): Promise<AskScreen> {
    return this.ask().create().then((screen) => {
      if (!this.migrated) return screen;
      return this.ask().replaceBlockedWords(this.projectedAsk).then(() => this.ask().screen());
    });
  }

  save(profile: unknown): Promise<AskScreen> {
    const next = this.migrated && profile && typeof profile === "object"
      ? { ...(profile as Record<string, unknown>), blockedWords: [...this.projectedAsk] }
      : profile;
    return this.ask().save(next);
  }

  delete(id: string): Promise<AskScreen> {
    return this.ask().delete(id);
  }

  setKey(id: string, key: string): Promise<AskScreen> {
    return this.ask().setKey(id, key);
  }

  setHook(id: string, secret: string): Promise<AskScreen> {
    return this.ask().setHook(id, secret);
  }

  test(id: string, question: string, personaId = ""): Promise<AskScreen> {
    return this.ask().test(id, question, personaId);
  }

  /** The silent test entry: the same pipeline, with the answer returned and no speech plan built. */
  testText(id: string, question: string, personaId = ""): Promise<string> {
    return this.ask().testText(id, question, personaId);
  }

  /** Every stored Ask history entry, newest first, for the diagnostics export (#489). */
  recentHistory(limit?: number): AskHistoryEntry[] {
    return this.ask().recentHistory(limit);
  }

  clearMemory(id: string): Promise<AskScreen> {
    return this.ask().clearMemory(id);
  }

  saveFacts(id: string, facts: unknown): Promise<AskScreen> {
    return this.ask().saveFacts(id, facts);
  }

  importPreview(config: string, persona: string): AskImportView {
    return this.ask().importPreview(config, persona);
  }

  importAccept(): Promise<AskScreen> {
    return this.ask().importAccept().then(async (screen) => {
      await this.deps.resync?.();
      return this.migrated ? this.ask().screen() : screen;
    });
  }

  importDiscard(): AskScreen {
    return this.ask().importDiscard();
  }

  /** A notice, a deleted line, and any other platform are not an Ask command. */
  owns(message: ChatMessage): boolean {
    if (message.noticeKind || message.deleted) return false;
    if (message.platform !== "twitch" && message.platform !== "youtube" && message.platform !== "kick") return false;
    return this.ask().owns(message.plainText, message.platform);
  }

  offer(message: ChatMessage): void {
    if (message.noticeKind || message.deleted) return;
    if (message.platform !== "twitch" && message.platform !== "youtube" && message.platform !== "kick") return;
    const botLogin = this.deps.bot()?.snapshot().botLogin ?? "";
    const echo = botLogin.length > 0 && message.username.toLowerCase() === botLogin.toLowerCase();
    const line: AskChatLine = {
      platform: message.platform,
      text: message.plainText,
      displayName: message.displayName,
      login: message.username,
      userId: message.authorId ?? "",
      roles: message.badges.map((badge) => badge.kind),
      echo,
    };
    void this.ask().offer(line).catch((err: unknown) => {
      this.deps.log.error("ask failed", { message: redactError(err) });
    });
  }

  private ask(): AskService {
    if (this.service) return this.service;
    const dir = this.deps.configDir();
    this.service = new AskService({
      dir,
      now: () => Date.now(),
      random: () => Math.random(),
      live: () => liveRecord(this.deps.chat()?.liveValues() ?? {}),
      blockedWords: () => {
        if (this.migrated) return this.projectedAsk;
        const speech = this.deps.chat()?.readTts().blockedWords ?? [];
        const bot = this.deps.bot()?.snapshot().filters.blacklist.map((item) => item.word) ?? [];
        return [...speech, ...bot];
      },
      voices: () => this.deps.chat()?.ttsSpeakers() ?? [],
      characterVoices: () => this.deps.chat()?.characterVoiceIds() ?? null,
      characterEngine: {
        enabled: () => this.deps.chat()?.readTts().characterVoiceEngineEnabled !== false,
        voiceFor: (persona) => {
          const chat = this.deps.chat();
          if (!chat) return persona.characterVoice === ASK_CHARACTER_PLAIN ? "" : normalizeCharacterVoiceId(persona.characterVoice);
          return resolveAskCharacterVoice(persona, chat.readTts()).voiceId;
        },
      },
      onProfiles: () => {
        this.deps.chat()?.stopCharacterEngineIfIdle();
      },
      fetchCompletion: fetchChatCompletion,
      speech: {
        speak: (clips: AskClip[], onDone: () => void) => {
          const chat = this.deps.chat();
          if (!chat) {
            onDone();
            return;
          }
          chat.speakAsk(clips, onDone);
        },
        warmCharacterVoice: (persona) => {
          this.deps.chat()?.warmAskCharacter(persona);
        },
      },
      chat: {
        post: async (text, platform) => {
          if (platform !== "twitch" && platform !== "youtube" && platform !== "kick") return;
          await this.deps.post(text, platform);
        },
      },
      conflicts: (command) => this.conflicts(command),
      seam: this.deps.seam,
    });
    return this.service;
  }

  private conflicts(command: string): { hooks: string[]; actions: string[] } {
    const name = command.trim().toLowerCase();
    if (!name) return { hooks: [], actions: [] };
    const hooks = (this.deps.bot()?.snapshot().hooks ?? [])
      .filter((hook) => hook.trigger.toLowerCase() === name)
      .map((hook) => hook.name);
    let actions: string[] = [];
    try {
      const disk = readActionsDisk(this.deps.configDir(), this.deps.files());
      actions = disk.rules.filter((rule) => rule.command.toLowerCase() === name).map((rule) => rule.name);
    } catch {
      actions = [];
    }
    return { hooks, actions };
  }
}

function liveRecord(values: Partial<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}
