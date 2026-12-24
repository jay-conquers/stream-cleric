/**
 * Action rules, alert clips, and the tip relay.
 * Chat intake still offers a line from acceptChat.
 * The window still calls these through Runtime, so the actions IPC module stays put.
 */

import { stoppedActionSay, type ActionSayPlatform, type ActionSayResult } from "../shared/action-say.ts";
import { editorRule, planEditorTest } from "../shared/actions-form";
import { alertClipKind } from "../shared/alert-media";
import type { ActionsScreen } from "../shared/api";
import { readBrandEnv, readBrandEnvFlag } from "../shared/brand";
import type { ConfigGuard } from "../shared/config-guard";
import { CHEER_DEDUPE_MS, cheerDedupeKey, shouldThankNotice } from "../shared/feed-toggles";
import { redactError } from "../shared/redact";
import { placementBox, type VideoPlacement } from "../shared/redeems";
import { activeLayoutCanvas } from "./overlay-layout";
import type { ChatMessage } from "../shared/types";
import { overlayAlertMessage, type EventSocketFrame } from "../shared/event-frame";
import type { AlertMedia } from "./alert-media";
import { readAlertClip } from "./actions/alert-clip";
import { actionsAreEnabled, readActionsDisk, writeActionsEnabled, writeActionsRules } from "./actions/file";
import { actionSoundFrame } from "./actions/overlay-sound";
import { ActionRunner } from "./actions/runner";
import { TipClient } from "./actions/tip-client";
import { ruleForTrigger } from "./actions/trigger";
import { sendActionWebhook } from "./actions/webhook";
import { loadBotLink } from "./bot-link";
import { RemoteBot } from "./bot-remote";
import { readChatSoundFile } from "./chat-sound-file";
import { loadKickRelay } from "./kick/files";
import type { StreamEvent } from "../shared/stream-event";

export interface ActionDeskDeps {
  dir: () => string;
  files: ConfigGuard;
  media: AlertMedia;
  log: {
    info: (message: string, fields?: Record<string, unknown>) => void;
    error: (message: string, fields?: Record<string, unknown>) => void;
  };
  cheerEvents: () => boolean;
  channel: () => string;
  layoutActive: () => boolean;
  postLocal: (text: string, platforms: ActionSayPlatform[]) => Promise<ActionSayResult> | null;
  posters: () => { selfNames: string[]; selfIds: string[]; botNames: string[]; botIds: string[] } | null;
  holdClip: (bytes: Uint8Array, mime: string) => string;
  registerClips: () => void;
  broadcast: (event: unknown, onlyPath: string) => void;
  publishFrame: (frame: EventSocketFrame) => void;
  injectChat: (line: { platform: string; user: string; text: string }) => void;
  emitActions: (screen: ActionsScreen) => void;
  resyncLive: () => void;
  kickRelayUrl: () => string;
  /** Tip alerts play even when custom actions are off. */
  onAlert?: (event: StreamEvent) => void;
  tipAlerts?: () => boolean;
}

/**
 * What `trigger()` answers while the global actions switch is off. It names
 * the emergency stop, which is how an assistant most likely meets the
 * switch: a stream also starts with actions off, and the runner turns them
 * off again after too many ran in one minute. The sentence holds in each
 * case: nothing runs until actions are turned back on.
 */
const ACTIONS_OFF_REFUSAL =
  "Actions are off, so that action did not run. The emergency stop (panic) turns them off, and they stay off until they are turned back on in the app.";

export class ActionDeskService {
  private actions: ActionRunner | null = null;
  private tips: TipClient | null = null;
  private actionSoundRoute = false;
  private actionCheerAt: { key: string; at: number }[] = [];

  constructor(private readonly deps: ActionDeskDeps) {}

  offerEvent(event: import("../shared/stream-event").StreamEvent): void {
    this.actionRunner().offerStream(event);
  }

  offerChat(message: ChatMessage): void {
    if (!this.cheerActionOpen(message)) return;
    try {
      this.actionRunner().offerChat(message);
    } catch (err) {
      this.deps.log.error("action offer failed", { message: redactError(err) });
    }
  }

  offerRedeem(redemption: {
    redemptionId: string;
    rewardTitle: string;
    userName: string;
    userLogin: string;
    userId: string;
    userInput: string;
  }): void {
    try {
      const channel = this.deps.channel();
      this.actionRunner().offerRedeem({ ...redemption, channel });
    } catch (err) {
      this.deps.log.error("action offer failed", { message: redactError(err) });
    }
  }

  state(): ActionsScreen {
    const disk = readActionsDisk(this.deps.dir(), this.deps.files);
    const activity = this.actionRunner().activity();
    return { ...disk, paused: activity.paused, log: activity.log, allowPrivateHttp: readBrandEnvFlag("HOOK_PRIVATE_HTTP") };
  }

  setEnabled(enabled: boolean): Promise<ActionsScreen> {
    return writeActionsEnabled(this.deps.dir(), enabled, this.deps.files).then(() => {
      if (enabled) this.actionRunner().clearBreaker();
      this.syncTips();
      this.deps.resyncLive();
      return this.state();
    });
  }

  save(rules: unknown): Promise<ActionsScreen> {
    if (!Array.isArray(rules)) throw new Error("Could not save actions.");
    return writeActionsRules(this.deps.dir(), rules, this.deps.files).then(() => this.state());
  }

  panic(): Promise<ActionsScreen> {
    return this.setEnabled(false);
  }

  syncTips(): void {
    try {
      this.tipClient().sync();
    } catch (err) {
      this.deps.log.error("tip relay skipped", { message: redactError(err) });
    }
  }

  stopTips(): void {
    this.tips?.stop();
  }

  skip(): void {
    this.deps.broadcast({ type: "overlay-alert-skip" }, "/ws/alerts");
  }

  clear(): void {
    this.deps.broadcast({ type: "overlay-alert-clear" }, "/ws/alerts");
  }

  /**
   * Run one saved rule now, by id: the path behind the `action_trigger` tool.
   * The client passes an id, not a rule body or a URL.
   *
   * The global switch is checked here (#610). `actions_panic` turns it off, and
   * the event runner runs nothing while it is off, so the one path that fires a
   * rule on demand honors the same stop: nothing runs, whatever the rule's own
   * flag says. It is checked before that flag, the way the runner reads it
   * first. The editor's Test button is the other path (`test()`), and it keeps
   * running by hand while actions are off.
   */
  async trigger(ruleId: string): Promise<string> {
    const disk = readActionsDisk(this.deps.dir(), this.deps.files);
    const rule = ruleForTrigger(disk.rules, ruleId);
    if (!rule) throw new Error("That action is not saved.");
    if (disk.enabled !== true) throw new Error(ACTIONS_OFF_REFUSAL);
    if (rule.enabled !== true) throw new Error("That action is turned off.");
    return this.test(rule);
  }

  postLine(text: string, platforms: ActionSayPlatform[]): Promise<ActionSayResult> {
    return this.postActionLine(text, platforms);
  }

  /**
   * Run one rule's steps by hand: the Actions editor's Test button, reached
   * through `app:actions-test`. It is the streamer's own doing, so it runs
   * while actions are off on purpose, and `trigger()` is where the global
   * switch is enforced instead.
   */
  async test(rule: unknown): Promise<string> {
    const plan = planEditorTest(editorRule(rule));
    if (plan.error) throw new Error(plan.error);
    let note = "";
    for (const step of plan.ops) {
      if (step.type === "sound") {
        try {
          await this.mustPlayActionSound({ path: step.path, volume: step.volume });
        } catch (err) {
          throw plainFileError(err);
        }
      }
      if (step.type === "alert") {
        if (step.path) {
          try {
            await this.mustShowAlertClip({
              path: step.path,
              volume: step.volume,
              durationMs: step.durationMs,
              title: step.title,
              user: "Test",
              amount: "",
              text: "",
              placement: alertClipKind(step.path) === "video" ? step.placement : undefined,
            });
          } catch (err) {
            throw plainFileError(err);
          }
        } else {
          this.deps.broadcast(overlayAlertMessage({
            media: "",
            clip: "",
            volume: 0,
            durationMs: step.durationMs,
            title: step.title,
            user: "Test",
            amount: "",
            text: "",
          }), "/ws/alerts");
        }
      }
      if (step.type === "chat") await this.postActionLine(step.text, step.platforms);
      if (step.type === "tts") this.deps.injectChat({ platform: "twitch", user: "test", text: step.text });
      if (step.type === "webhook") {
        const result = await sendActionWebhook(
          { url: step.url, method: step.method, body: step.text },
          fetch,
          { allowPrivateHttp: readBrandEnvFlag("HOOK_PRIVATE_HTTP") },
        );
        if (!result.ok) throw new Error(result.message);
        note = result.message;
      }
    }
    return note;
  }

  /** One action per cheer. EventSub wins once that subscription is up, without changing thank-yous. */
  private cheerActionOpen(message: ChatMessage): boolean {
    if (message.noticeKind !== "cheer") return true;
    const at = message.timestamp;
    this.actionCheerAt = this.actionCheerAt.filter((item) => at - item.at < CHEER_DEDUPE_MS && at - item.at >= 0);
    const key = cheerDedupeKey(message);
    const already = key ? this.actionCheerAt.some((item) => item.key === key) : false;
    if (!shouldThankNotice({
      noticeKind: message.noticeKind,
      cheerVia: message.cheerVia,
      cheerEvents: this.deps.cheerEvents(),
      alreadyThanked: already,
    })) return false;
    if (key) this.actionCheerAt.push({ key, at });
    return true;
  }

  private actionRunner(): ActionRunner {
    if (!this.actions) {
      const dir = this.deps.dir();
      this.actions = new ActionRunner({
        dir,
        log: this.deps.log,
        postingIds: () => this.postingIds(),
        post: (text, platforms) => this.postActionLine(text, platforms),
        play: (sound) => this.playActionSound(sound),
        show: (clip) => this.showAlertClip(clip),
        hook: (call) => sendActionWebhook(call, fetch, { allowPrivateHttp: readBrandEnvFlag("HOOK_PRIVATE_HTTP") }).then((result) => ({ code: result.code })),
        publish: (frame) => this.deps.publishFrame(frame),
        layoutActive: () => this.deps.layoutActive(),
        speak: (line) => this.deps.injectChat(line),
        onActivity: () => this.deps.emitActions(this.state()),
      });
    }
    return this.actions;
  }

  private postingIds(): string[] {
    const posters = this.deps.posters();
    if (!posters) return [];
    return [...posters.botIds, ...posters.botNames, ...posters.selfIds, ...posters.selfNames];
  }

  private async playActionSound(sound: { path: string; volume: number }): Promise<void> {
    try {
      await this.mustPlayActionSound(sound);
    } catch (err) {
      this.deps.log.info("action sound skipped", { reason: soundSkipReason(redactError(err)) });
    }
  }

  private async mustPlayActionSound(sound: { path: string; volume: number }): Promise<void> {
    const file = await readChatSoundFile(sound.path, this.deps.media);
    this.ensureActionClipRoute();
    const id = this.deps.holdClip(file.bytes, file.mime);
    this.deps.broadcast(actionSoundFrame(id, sound.volume), "/ws/alerts");
  }

  private async showAlertClip(clip: {
    path: string;
    volume: number;
    durationMs: number;
    title: string;
    user: string;
    amount: string;
    text: string;
    placement?: VideoPlacement;
  }): Promise<void> {
    try {
      await this.mustShowAlertClip(clip);
    } catch (err) {
      this.deps.log.info("action alert skipped", { reason: alertClipSkipReason(redactError(err)) });
    }
  }

  private async mustShowAlertClip(clip: {
    path: string;
    volume: number;
    durationMs: number;
    title: string;
    user: string;
    amount: string;
    text: string;
    placement?: VideoPlacement;
  }): Promise<void> {
    const file = await readAlertClip(clip.path, this.deps.media);
    this.ensureActionClipRoute();
    const id = this.deps.holdClip(file.bytes, file.mime);
    const canvas = activeLayoutCanvas(this.deps.dir(), this.deps.files) ?? undefined;
    const box = file.kind === "video" && clip.placement ? placementBox(clip.placement, 16 / 9, canvas) : null;
    this.deps.broadcast(overlayAlertMessage({
      media: file.kind,
      clip: id,
      volume: clip.volume,
      durationMs: clip.durationMs,
      title: clip.title,
      user: clip.user,
      amount: clip.amount,
      text: clip.text,
      box,
    }), "/ws/alerts");
  }

  private ensureActionClipRoute(): void {
    if (this.actionSoundRoute) return;
    this.actionSoundRoute = true;
    this.deps.registerClips();
  }

  private async postActionLine(text: string, platforms: ActionSayPlatform[]): Promise<ActionSayResult> {
    const dir = this.deps.dir();
    const link = loadBotLink(dir, this.deps.files);
    if (link.mode === "server") {
      if (!link.serverUrl || link.adminToken.length < 16) return stoppedActionSay(platforms, "bot-stopped");
      try {
        return await new RemoteBot(link.serverUrl, link.adminToken).postActionChat(text, platforms);
      } catch (err) {
        const message = redactError(err);
        if (message === "rate") return stoppedActionSay(platforms, "rate");
        this.deps.log.error("action chat failed", { message });
        return stoppedActionSay(platforms, "unreachable");
      }
    }
    const posted = this.deps.postLocal(text, platforms);
    if (!posted) return stoppedActionSay(platforms, "bot-stopped");
    return posted;
  }

  private tipClient(): TipClient {
    if (this.tips) return this.tips;
    const dir = this.deps.dir();
    this.tips = new TipClient({
      dir,
      relayUrl: () => readBrandEnv("KICK_RELAY_URL")?.trim() || this.deps.kickRelayUrl(),
      relaySecret: () => loadKickRelay(dir, this.deps.files).secret,
      actionsEnabled: () => actionsAreEnabled(dir, this.deps.files) || this.deps.tipAlerts?.() === true,
      files: this.deps.files,
      onTip: (event) => {
        try {
          this.deps.onAlert?.(event);
        } catch (err) {
          this.deps.log.error("tip alert failed", { message: redactError(err) });
        }
        this.actionRunner().offerStream(event);
        this.tips?.sync();
      },
      log: this.deps.log,
    });
    return this.tips;
  }
}

function plainFileError(err: unknown): Error {
  const message = err instanceof Error ? err.message : "";
  if (message && !message.includes("/") && !message.includes("\\") && message.length < 160) return new Error(message);
  return new Error("That file could not be played.");
}

function alertClipSkipReason(message: string): string {
  if (/does not match its type/i.test(message)) return "not-media";
  if (/local audio, image, or video/i.test(message)) return "unsafe-path";
  if (/too large/i.test(message)) return "too-large";
  return "missing";
}

function soundSkipReason(message: string): string {
  if (/does not look like an audio file/i.test(message)) return "not-audio";
  if (/local audio/i.test(message)) return "unsafe-path";
  if (/empty or larger/i.test(message)) return "unreadable";
  return "missing";
}
