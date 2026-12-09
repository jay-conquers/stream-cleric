/**
 * Desk wiring for Ask. The provider and the saved file stay in AskService.
 * This file decides which chat line is a command, checks bot hooks and action
 * rules for the same command, and hands speech and chat back to the desk.
 */

import type { AskChatLine } from "../shared/ask-ai";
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
  readTts(): { blockedWords: readonly string[] };
  ttsSpeakers(): readonly string[];
  speakAsk(clips: AskClip[], onDone: () => void): void;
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
}

export class AskDesk {
  private service: AskService | null = null;

  constructor(private readonly deps: AskDeskDeps) {}

  screen(): AskScreen {
    return this.ask().screen();
  }

  create(): Promise<AskScreen> {
    return this.ask().create();
  }

  save(profile: unknown): Promise<AskScreen> {
    return this.ask().save(profile);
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

  test(id: string, question: string): Promise<AskScreen> {
    return this.ask().test(id, question);
  }

  importPreview(config: string, persona: string): AskImportView {
    return this.ask().importPreview(config, persona);
  }

  importAccept(): Promise<AskScreen> {
    return this.ask().importAccept();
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
        const speech = this.deps.chat()?.readTts().blockedWords ?? [];
        const bot = this.deps.bot()?.snapshot().filters.blacklist.map((item) => item.word) ?? [];
        return [...speech, ...bot];
      },
      voices: () => this.deps.chat()?.ttsSpeakers() ?? [],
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
