/**
 * One live poll for the desk. Votes arrive from chat. The overlay hears the
 * tally. A start message and an end message go out through the bot account
 * when announcements are on and a bot is connected.
 */

import crypto from "node:crypto";
import path from "node:path";
import type { ActionSayPlatform, ActionSayResult } from "../shared/action-say";
import type { ConfigGuard } from "../shared/config-guard";
import { writePrivateJson } from "../shared/private-file";
import {
  PollSession,
  readDraft,
  type PollScreen,
} from "../shared/polls";
import type { ChatMessage } from "../shared/types";

export interface PollDeps {
  dir: () => string;
  files: ConfigGuard;
  now: () => number;
  sendLayout: (event: unknown) => void;
  broadcast: (event: unknown, path: string) => void;
  sendTo: (id: string, event: unknown) => void;
  onOpen: (listener: (pathname: string, info: { id: string }) => void) => void;
  emit: (screen: PollScreen) => void;
  announce: (text: string, platforms: ActionSayPlatform[]) => Promise<ActionSayResult>;
  platforms: () => ActionSayPlatform[];
  log: { error: (message: string, extra?: Record<string, unknown>) => void };
  schedule?: (fn: () => void, ms: number) => { cancel: () => void };
}

export class PollService {
  private readonly session = new PollSession();
  private timer: { cancel: () => void } | null = null;
  private sayGeneration = 0;
  private readonly schedule: (fn: () => void, ms: number) => { cancel: () => void };

  constructor(private readonly deps: PollDeps) {
    this.schedule = deps.schedule ?? defaultSchedule;
    const read = deps.files.readUserJson(this.file(), { using: "the default polls" });
    if (read.kind === "ok") this.session.load(read.value);
    deps.onOpen((pathname, info) => {
      if (pathname !== "/ws/polls" && pathname !== "/ws/layout") return;
      const poll = this.session.overlay(this.deps.now());
      if (!poll) return;
      this.deps.sendTo(info.id, { type: "poll", poll });
    });
  }

  screen(): PollScreen {
    this.catchUp();
    return this.session.screen();
  }

  async start(input: unknown): Promise<PollScreen> {
    this.catchUp();
    const draft = readDraft(input);
    if (!draft.ok) throw new Error(draft.error);
    const began = this.session.start(draft.draft, this.deps.now(), crypto.randomUUID());
    if (!began.ok) throw new Error(began.error);
    this.persist();
    this.arm();
    this.push();
    if (this.session.announce) await this.say(began.text);
    return this.session.screen();
  }

  async end(): Promise<PollScreen> {
    if (this.session.active?.status !== "running") throw new Error("No poll is running.");
    const closed = this.session.end(this.deps.now());
    if (!closed.ok) throw new Error(closed.error);
    await this.afterClose(closed.text);
    return this.session.screen();
  }

  async cancel(): Promise<PollScreen> {
    const now = this.deps.now();
    if (this.session.active?.status === "running" && now >= this.session.active.endsAt) return this.end();
    const closed = this.session.cancel(now);
    if (!closed.ok) throw new Error(closed.error);
    this.persist();
    this.arm();
    this.push();
    return this.session.screen();
  }

  setAnnounce(on: boolean): PollScreen {
    this.session.setAnnounce(on);
    this.persist();
    const screen = this.session.screen();
    this.deps.emit(screen);
    return screen;
  }

  setShowGraph(on: boolean): PollScreen {
    this.session.setShowGraph(on);
    this.catchUp();
    this.persist();
    this.push();
    return this.session.screen();
  }

  setGraphStyle(style: unknown): PollScreen {
    this.session.setGraphStyle(style);
    this.catchUp();
    this.persist();
    this.push();
    return this.session.screen();
  }

  async rerun(id: string): Promise<PollScreen> {
    this.catchUp();
    const began = this.session.rerun(id, this.deps.now(), crypto.randomUUID());
    if (!began.ok) throw new Error(began.error);
    this.persist();
    this.arm();
    this.push();
    if (this.session.announce) await this.say(began.text);
    return this.session.screen();
  }

  offer(message: ChatMessage): void {
    if (message.noticeKind || message.deskOnly || message.deleted) return;
    if (message.kind !== "chat" && message.kind !== "action") return;
    this.catchUp();
    const userId = message.authorId?.trim() || message.username.trim().toLowerCase();
    const outcome = this.session.cast({ platform: message.platform, userId, text: message.plainText });
    if (outcome === "counted" || outcome === "changed") this.push();
  }

  private catchUp(): void {
    const kind = this.session.tick(this.deps.now());
    if (kind === "ended") void this.afterClose(this.session.lastEndText);
    else if (kind === "hidden") this.push();
  }

  private async afterClose(text: string): Promise<void> {
    this.persist();
    this.arm();
    this.push();
    if (this.session.announce && text) await this.say(text);
  }

  private arm(): void {
    this.timer?.cancel();
    this.timer = null;
    const now = this.deps.now();
    const active = this.session.active;
    if (!active) return;
    const at = active.status === "running" ? active.endsAt : this.session.overlay(now) ? active.holdUntil : 0;
    if (!at) return;
    this.timer = this.schedule(() => {
      this.timer = null;
      this.catchUp();
    }, Math.max(0, at - now));
  }

  private push(): void {
    const now = this.deps.now();
    this.deps.emit(this.session.screen());
    const event = { type: "poll", poll: this.session.overlay(now) };
    this.deps.sendLayout(event);
    this.deps.broadcast(event, "/ws/polls");
  }

  private persist(): void {
    void writePrivateJson(this.file(), this.session.file()).catch((err: unknown) => {
      this.deps.log.error("poll save failed", { message: err instanceof Error ? err.message : "save failed" });
    });
  }

  private file(): string {
    return path.join(this.deps.dir(), "polls.json");
  }

  private async say(text: string): Promise<void> {
    const generation = ++this.sayGeneration;
    const platforms = this.deps.platforms();
    const apply = (note: string) => {
      if (generation !== this.sayGeneration) return;
      this.session.announceNote = note;
      this.deps.emit(this.session.screen());
    };
    if (platforms.length === 0) {
      apply("No chat platform is on, so this was not posted in chat.");
      return;
    }
    try {
      const result = await this.deps.announce(text, platforms);
      apply(noteFor(result));
    } catch (err) {
      this.deps.log.error("poll announcement failed", { message: err instanceof Error ? err.message : "announcement failed" });
      apply("This announcement was not posted in chat.");
    }
  }
}

function noteFor(result: ActionSayResult): string {
  if (result.results.some((row) => row.posted)) return "";
  const reason = result.results[0]?.reason;
  if (reason === "rate") return "Chat is rate limited, so this announcement was not posted.";
  if (reason === "bot-stopped" || reason === "no-account") return "No bot account is connected, so this was not posted in chat.";
  if (reason === "not-live") return "Chat is not live, so this announcement was not posted.";
  if (reason === "platform-off") return "That chat platform is off, so this was not posted.";
  return "This announcement was not posted in chat.";
}

function defaultSchedule(fn: () => void, ms: number): { cancel: () => void } {
  const handle = setTimeout(fn, ms);
  handle.unref?.();
  return { cancel: () => clearTimeout(handle) };
}
