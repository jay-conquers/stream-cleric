import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBodyBuffer } from "../http-body";
import {
  alertStallMs,
  chooseSoundFile,
  firstExistingSound,
  normalizePlacement,
  placementBox,
  planRewardImport,
  redeemCooldownProblem,
  redeemPromptProblem,
  redeemSoundFiles,
  sameTitle,
  REDEEM_PROMPT_CLEAR_REFUSAL,
  type ImportedMapping,
  type RedeemCreateFields,
  type RedeemMapping,
  type RedeemSnapshot,
  type RedeemWriteFields,
  type TwitchRewardRef,
} from "../../shared/redeems";
import type { WithoutSeq, AppEvent } from "../../shared/types";
import { brand } from "../../shared/brand";
import { isPlatformEnabled } from "../../shared/platform/selection";
import { redactError } from "../../shared/redact";
import type { AppContext } from "../stages/types";
import type { TwitchReward } from "../twitch/helix";
import { chatFromRedemption } from "../../shared/parsers/eventsub-events";
import { redeemSpeechText } from "../../shared/tts-builtin";
import { EventSubClient, type EventSubRedemption } from "./eventsub";
import { registerAlertOverlayConnection } from "../alert-overlay-log";
import { buildAlertsPage, overlayHelloMessage } from "./overlay-page";
import { applyPageTickets, authenticateDocument, documentResponseHeaders, mediaTicketAllowed, sendDocumentRefusal, sendMediaRefusal } from "../overlay-documents";
import { AlertQueue, type AlertJob } from "./queue";
import { defaultSoundFolder, loadRedeemFile, normalizeMapping, saveRedeemFile, type RedeemFile } from "./store";
import { OverlayAudio } from "../overlay-audio";
import { activeLayoutCanvas } from "../overlay-layout";

const REWARD_ID = /^[A-Za-z0-9_-]{1,80}$/;

export class RedeemEngine {
  private readonly file: string;
  private data: RedeemFile;
  private rewards: TwitchReward[] = [];
  private manageable = new Set<string>();
  private readonly queue = new AlertQueue();
  private readonly eventsub: EventSubClient;
  private status = "Channel points are idle";
  private started = false;
  private stall: ReturnType<typeof setTimeout> | null = null;
  private playing = false;
  private removeAuth: (() => void) | null = null;
  private removeSocket: (() => void) | null = null;
  private removeSocketClose: (() => void) | null = null;
  private removeText: (() => void) | null = null;
  private readonly overlay: { html: string; hash: string };
  private staleOverlay = false;
  /** Files chosen for recent plays. The overlay asks again by job id after the queue has moved on. */
  private readonly playedFiles = new Map<string, { rewardId: string; filePath: string; files: string[] }>();
  private playSeq = 0;
  private readonly alertAudio: OverlayAudio;

  constructor(
    private readonly ctx: AppContext,
    private readonly random: () => number = Math.random,
  ) {
    this.overlay = buildAlertsPage(ctx.version);
    const dir = path.dirname(ctx.settings.file);
    this.alertAudio = new OverlayAudio(dir, (event) => ctx.server.broadcast(event, "/ws/alerts"), ctx.host.files);
    this.file = path.join(dir, "redeems.json");
    this.data = loadRedeemFile(this.file, defaultSoundFolder(), ctx.host.files);
    this.eventsub = new EventSubClient({
      subscribe: async (sessionId) => {
        const user = this.user();
        if (!user) throw new Error("Log in with Twitch first.");
        await ctx.helix.subscribeRedemptions(user.userId, sessionId);
      },
      onRedemption: (redemption) => {
        void this.onRedemption(redemption).catch((err: unknown) => {
          this.ctx.log.error("redeem failed", { message: redactError(err) });
        });
      },
      onStatus: (detail) => {
        this.status = detail;
        this.publish();
      },
      log: ctx.log,
    });
  }

  alertsPage(): string {
    return this.overlay.html;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const server = this.ctx.server;
    server.registerRoute("GET", "/overlay/alerts", (_req, res, url) => {
      const auth = authenticateDocument({
        server,
        url,
        page: "alerts",
        dir: path.dirname(this.ctx.settings.file),
        guard: this.ctx.host.files,
      });
      if (!auth.ok) {
        sendDocumentRefusal(res);
        return;
      }
      const html = applyPageTickets(this.overlay.html, auth.tickets);
      res.writeHead(200, documentResponseHeaders(Buffer.byteLength(html)));
      res.end(html);
    });
    registerAlertOverlayConnection(server, this.ctx.log);
    server.registerRoute("POST", "/overlay/alerts/log", async (req, res) => {
      if (!server.checkSideDoor(req, "alerts")) {
        res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      const body = await readJsonBody(req);
      const overlayHash = typeof body.overlayHash === "string" ? body.overlayHash : "";
      const jobId = typeof body.jobId === "string" ? body.jobId : "";
      this.ctx.log.error("overlay missing placement box", { overlayHash, jobId });
      this.staleOverlay = true;
      this.publish();
      res.writeHead(204);
      res.end();
    });
    server.registerRoute("POST", "/overlay/alerts/done", async (req, res) => {
      if (!server.checkSideDoor(req, "alerts")) {
        res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      const body = await readBodyBuffer(req, 20_000);
      if (!body) throw new Error("body too large");
      let id = "";
      try {
        const parsed = JSON.parse(body.toString("utf8")) as { id?: unknown };
        if (typeof parsed.id === "string") id = parsed.id;
      } catch {
        id = "";
      }
      this.finish(id);
      res.writeHead(204);
      res.end();
    });
    server.registerPrefix("GET", "/overlay/media/", (req, res, url) => {
      // W3.4: hosted mode requires the page's `doc` credential before any media
      // lookup, so a missing/invalid ticket is the same refusal whether or not
      // the reward exists. Desktop wiring admits every request as before.
      if (!mediaTicketAllowed(server.overlayAuth, url)) {
        sendMediaRefusal(res);
        return;
      }
      const rewardId = decodeURIComponent(url.pathname.slice("/overlay/media/".length));
      // The page already sends ?job=. That id is the play that chose a file. The path stays /overlay/media/<rewardId>.
      this.serveMedia(req, res, rewardId, url.searchParams.get("job") ?? "");
    });
    this.removeSocket = server.onSocketOpen((pathname) => {
      if (pathname !== "/ws/alerts") return;
      server.broadcast(overlayHelloMessage(this.ctx.version, this.overlay.hash), "/ws/alerts");
      this.alertAudio.broadcast();
      if (this.queue.current && !this.playing && this.overlayCount() > 0) this.begin(this.queue.current);
      else if (this.playing) this.pushCurrent();
      this.publish();
    });
    this.removeText = server.onClientText((text) => {
      let message: { type?: string; overlayHash?: string };
      try {
        message = JSON.parse(text) as { type?: string; overlayHash?: string };
      } catch {
        return;
      }
      if (message.type !== "overlay-hello" || typeof message.overlayHash !== "string") return;
      if (message.overlayHash !== this.overlay.hash) {
        this.staleOverlay = true;
        this.ctx.log.error("stale overlay connected", { overlayHash: message.overlayHash, expected: this.overlay.hash });
      } else {
        // The page reloaded and now reports the current hash. Clear before
        // publish(), so the next desk snapshot stops showing the stale banner.
        this.staleOverlay = false;
      }
      this.publish();
    });
    this.removeSocketClose = server.onSocketClose((pathname) => {
      if (pathname === "/ws/alerts") this.publish();
    });
    this.removeAuth = this.ctx.auth.addListener(() => {
      void this.onAuth();
    });
    await this.onAuth();
  }

  async stop(): Promise<void> {
    this.started = false;
    this.eventsub.stop();
    if (this.stall) clearTimeout(this.stall);
    this.removeAuth?.();
    this.removeSocket?.();
    this.removeSocketClose?.();
    this.removeText?.();
    this.removeText = null;
  }

  snapshot(): RedeemSnapshot {
    const auth = this.ctx.auth.state();
    const rows = this.rewards.filter((reward) => !this.isHidden(reward.id)).map((reward) => ({
      id: reward.id,
      title: reward.title,
      cost: reward.cost,
      enabledOnTwitch: reward.enabled,
      manageable: this.manageable.has(reward.id),
      prompt: reward.prompt,
      cooldownSec: reward.cooldownSec,
      mapping: this.mappingFor(reward),
    }));
    for (const mapping of this.data.mappings) {
      if (mapping.rewardId && this.isHidden(mapping.rewardId)) continue;
      if (mapping.rewardId && rows.some((row) => row.id === mapping.rewardId)) continue;
      if (rows.some((row) => sameTitle(row.title, mapping.title))) continue;
      rows.push({
        id: mapping.rewardId,
        title: mapping.title,
        cost: 0,
        enabledOnTwitch: false,
        manageable: false,
        prompt: "",
        cooldownSec: 0,
        mapping,
      });
    }
    return {
      status: this.status,
      scopeMissing: auth.loggedIn && auth.missingScopes.includes("channel:read:redemptions"),
      canManage: auth.loggedIn && !auth.missingScopes.includes("channel:manage:redemptions"),
      overlayUrl: `http://${this.ctx.server.host}:${this.ctx.server.port}/overlay/alerts`,
      overlayCount: this.overlayCount(),
      overlayVersion: this.ctx.version,
      overlayHash: this.overlay.hash,
      staleOverlay: this.staleOverlay,
      soundFolder: this.data.soundFolder,
      rewards: rows,
      hidden: this.hiddenList(),
      queue: this.queue.snapshot(),
      alertVolume: this.alertAudio.volume(),
    };
  }

  setAlertVolume(value: unknown): Promise<RedeemSnapshot> {
    return this.alertAudio.save(value).then(() => {
      this.publish();
      return this.snapshot();
    });
  }

  setShoutoutVolume(value: unknown): Promise<number> {
    return this.alertAudio.saveShoutouts(value);
  }

  async refresh(): Promise<RedeemSnapshot> {
    await this.loadRewards();
    this.publish();
    return this.snapshot();
  }

  async saveMapping(input: RedeemMapping): Promise<RedeemSnapshot> {
    const mapping = normalizeMapping({
      ...input,
      title: input.title.trim(),
      filePath: input.filePath.trim(),
    });
    if (!mapping.title) throw new Error("That reward has no title.");
    const index = this.data.mappings.findIndex(
      (item) => (mapping.rewardId && item.rewardId === mapping.rewardId) || sameTitle(item.title, mapping.title),
    );
    if (index >= 0) this.data.mappings[index] = mapping;
    else this.data.mappings.push(mapping);
    await saveRedeemFile(this.file, this.data, this.ctx.host.files);
    this.publish();
    return this.snapshot();
  }

  async createReward(
    title: string,
    cost: number,
    extras: RedeemCreateFields = {},
  ): Promise<RedeemSnapshot> {
    this.requireManage();
    const user = this.requireUser();
    const prompt = extras.prompt?.trim();
    if (prompt) {
      const problem = redeemPromptProblem(prompt);
      if (problem) throw new Error(problem);
    }
    const cooldownSec = extras.cooldownSec ?? 0;
    const cooldownProblem = redeemCooldownProblem(cooldownSec);
    if (cooldownProblem) throw new Error(cooldownProblem);
    const reward = await this.ctx.helix.createCustomReward(user.userId, title, cost, {
      ...(prompt ? { prompt } : {}),
      ...(extras.cooldownSec !== undefined ? { cooldownSec } : {}),
    });
    this.data.mappings.push({
      rewardId: reward.id,
      title: reward.title,
      action: "none",
      filePath: "",
      volume: 100,
      maxDurationMs: null,
      enabled: true,
      placement: undefined,
    });
    await saveRedeemFile(this.file, this.data, this.ctx.host.files);
    await this.loadRewards();
    this.publish();
    return this.snapshot();
  }

  async updateTwitchReward(
    rewardId: string,
    patch: RedeemWriteFields,
  ): Promise<RedeemSnapshot> {
    if (!this.manageable.has(rewardId)) throw new Error(`Twitch only lets ${brand.displayName} edit rewards ${brand.displayName} created.`);
    const user = this.requireUser();
    const next = { ...patch };
    if (next.prompt !== undefined) {
      const prompt = next.prompt.trim();
      // Twitch's update ignores an empty prompt; it never clears the saved one.
      if (!prompt) throw new Error(REDEEM_PROMPT_CLEAR_REFUSAL);
      const problem = redeemPromptProblem(prompt);
      if (problem) throw new Error(problem);
      next.prompt = prompt;
    }
    if (next.cooldownSec !== undefined) {
      const problem = redeemCooldownProblem(next.cooldownSec);
      if (problem) throw new Error(problem);
    }
    await this.ctx.helix.updateCustomReward(user.userId, rewardId, next);
    const mapping = this.data.mappings.find((item) => item.rewardId === rewardId);
    if (mapping && patch.title) mapping.title = patch.title.trim();
    if (mapping) await saveRedeemFile(this.file, this.data, this.ctx.host.files);
    await this.loadRewards();
    this.publish();
    return this.snapshot();
  }

  /**
   * A reward this app created is deleted on Twitch first. Anything else is removed
   * from the app only, and a Twitch id is remembered so refresh does not bring it back.
   */
  async deleteReward(rewardId: string, title: string): Promise<RedeemSnapshot> {
    const id = rewardId.trim();
    const name = title.trim();
    if (id && this.manageable.has(id)) {
      this.requireManage();
      const user = this.requireUser();
      await this.ctx.helix.deleteCustomReward(user.userId, id);
      this.removeMapping(id, name);
      this.rewards = this.rewards.filter((reward) => reward.id !== id);
      this.manageable.delete(id);
    } else if (id) {
      this.removeMapping(id, name);
      this.rememberHidden(id, name || id);
    } else if (name) {
      const index = this.data.mappings.findIndex((item) => !item.rewardId && sameTitle(item.title, name));
      if (index < 0) throw new Error("That redeem is not in the app.");
      this.data.mappings.splice(index, 1);
    } else {
      throw new Error("That redeem is not in the app.");
    }
    await saveRedeemFile(this.file, this.data, this.ctx.host.files);
    this.forgetQueued(id);
    this.publish();
    return this.snapshot();
  }

  /** Put a hidden Twitch reward back on the list. Twitch itself is unchanged. */
  async restoreHiddenReward(rewardId: string): Promise<RedeemSnapshot> {
    const id = rewardId.trim();
    this.data.hidden = this.hiddenList().filter((item) => item.id !== id);
    await saveRedeemFile(this.file, this.data, this.ctx.host.files);
    this.publish();
    return this.snapshot();
  }

  /**
   * Write a confirmed import. Existing file paths stay. Nothing is written when the plan does not change.
   */
  async applyImported(effects: ImportedMapping[], twitch: TwitchRewardRef[]): Promise<{ added: number; filled: number; left: number }> {
    const known = this.rewards.filter((reward) => !this.isHidden(reward.id)).map((reward) => ({ id: reward.id, title: reward.title }));
    const visibleTwitch = twitch.filter((reward) => !this.isHidden(reward.id));
    const visibleEffects = effects.filter((effect) => !effect.twitchId || !this.isHidden(effect.twitchId));
    const planned = planRewardImport(this.data.mappings, visibleEffects, visibleTwitch, known);
    if (!planned.changed) return { added: planned.added, filled: planned.filled, left: planned.left };
    const previous = this.data.mappings;
    this.data.mappings = planned.mappings;
    try {
      await saveRedeemFile(this.file, this.data, this.ctx.host.files);
    } catch (err) {
      this.data.mappings = previous;
      throw err;
    }
    this.publish();
    return { added: planned.added, filled: planned.filled, left: planned.left };
  }

  async test(rewardId: string, draft?: RedeemMapping): Promise<void> {
    const reward = this.rewards.find((item) => item.id === rewardId);
    const stored = this.data.mappings.find((item) => item.rewardId === rewardId) ?? (reward ? this.mappingFor(reward) : null);
    const mapping = draft ? normalizeMapping({ ...stored, ...draft, rewardId: draft.rewardId || rewardId }) : stored;
    if (!mapping || mapping.action === "none") throw new Error("Choose video, sound, or Read with TTS before testing.");
    if (mapping.action === "tts") {
      void this.ctx.host.chat?.inject({ platform: "twitch", user: "test", text: "This is a test of the reward." });
      return;
    }
    const files = redeemSoundFiles(mapping);
    const filePath = chooseSoundFile(files, (file) => this.ctx.host.media.exists(file), this.random);
    if (!filePath) {
      if (files.length === 0) throw new Error("Choose a file first. Sounds can stay empty until you add them.");
      throw new Error("That file is not on disk.");
    }
    this.enqueue(
      {
        id: `test-${Date.now()}-${this.playSeq++}`,
        rewardId: mapping.rewardId || rewardId,
        title: mapping.title,
        action: mapping.action,
        filePath,
        volume: mapping.volume,
        maxDurationMs: mapping.maxDurationMs,
        placement: mapping.placement,
        owned: false,
        userName: "test",
      },
      files,
    );
  }

  skip(): RedeemSnapshot {
    this.queue.skip();
    this.haltAndContinue();
    return this.snapshot();
  }

  clearQueue(): RedeemSnapshot {
    this.queue.clear();
    this.haltAndContinue();
    return this.snapshot();
  }

  /** Stop EventSub when Twitch is off. Reward files stay on disk. */
  setPlatformEnabled(on: boolean): void {
    if (!this.started) return;
    if (on) {
      if (this.status === "Twitch is off.") void this.onAuth();
      return;
    }
    if (this.status === "Twitch is off.") return;
    this.eventsub.stop();
    this.status = "Twitch is off.";
    this.publish();
  }

  private async onAuth(): Promise<void> {
    if (!isPlatformEnabled(this.ctx.settings.load().platforms, "twitch")) {
      this.eventsub.stop();
      this.status = "Twitch is off.";
      this.publish();
      return;
    }
    const auth = this.ctx.auth.state();
    if (!auth.loggedIn || !auth.userId) {
      this.eventsub.stop();
      this.rewards = [];
      this.manageable.clear();
      this.status = "Log in with Twitch to hear channel points.";
      this.publish();
      return;
    }
    if (auth.missingScopes.includes("channel:read:redemptions")) {
      this.eventsub.stop();
      this.status = "Reconnect Twitch to read channel point rewards. Chat and moderation keep working.";
      this.publish();
      return;
    }
    try {
      await this.loadRewards();
    } catch (err) {
      this.status = redactError(err);
      this.ctx.log.error("reward list failed", { message: this.status });
    }
    this.eventsub.start();
    this.publish();
  }

  private async loadRewards(): Promise<void> {
    const user = this.requireUser();
    const [all, owned] = await Promise.all([
      this.ctx.helix.listCustomRewards(user.userId, false),
      this.ctx.helix.listCustomRewards(user.userId, true),
    ]);
    this.rewards = all;
    this.manageable = new Set(owned.map((reward) => reward.id));
    let changed = false;
    for (const reward of all) {
      if (this.isHidden(reward.id)) continue;
      const byTitle = this.data.mappings.find((item) => !item.rewardId && sameTitle(item.title, reward.title));
      if (byTitle) {
        byTitle.rewardId = reward.id;
        byTitle.title = reward.title;
        changed = true;
      }
    }
    if (changed) await saveRedeemFile(this.file, this.data, this.ctx.host.files);
  }

  private async onRedemption(redemption: EventSubRedemption): Promise<void> {
    const channel = this.ctx.settings.load().twitchChannel || this.ctx.auth.state().login || "";
    this.ctx.offerRedeem?.({
      redemptionId: redemption.redemptionId,
      rewardTitle: redemption.rewardTitle,
      userName: redemption.userName,
      userLogin: redemption.userLogin,
      userId: redemption.userId,
      userInput: redemption.userInput,
    });
    this.ctx.acceptChat?.(chatFromRedemption(redemption, channel));
    const reward = this.rewards.find((item) => item.id === redemption.rewardId);
    const mapping =
      this.data.mappings.find((item) => item.rewardId === redemption.rewardId) ??
      this.data.mappings.find((item) => sameTitle(item.title, redemption.rewardTitle));
    const owned = this.manageable.has(redemption.rewardId);
    if (mapping && !mapping.rewardId) {
      mapping.rewardId = redemption.rewardId;
      await saveRedeemFile(this.file, this.data, this.ctx.host.files);
    }
    if (!mapping || !mapping.enabled || mapping.action === "none") {
      if (owned) void this.fulfill(redemption.rewardId, redemption.redemptionId);
      return;
    }
    if (mapping.action === "tts") {
      const text = redeemSpeechText(mapping.action, redemption.userInput);
      if (!text) this.emit({ type: "toast", tone: "error", text: "That redeem had no text to read." });
      else void this.ctx.host.chat?.inject({ platform: "twitch", user: redemption.userName, text });
      if (owned) void this.fulfill(redemption.rewardId, redemption.redemptionId);
      return;
    }
    const files = redeemSoundFiles(mapping);
    const filePath = chooseSoundFile(files, (file) => this.ctx.host.media.exists(file), this.random);
    if (!filePath) {
      this.emit({
        type: "toast",
        tone: "error",
        text: `${mapping.title} has no playable file yet.`,
      });
      return;
    }
    this.enqueue(
      {
        id: `redeem-${redemption.redemptionId}`,
        rewardId: redemption.rewardId,
        title: reward?.title || mapping.title,
        action: mapping.action,
        filePath,
        volume: mapping.volume,
        maxDurationMs: mapping.maxDurationMs,
        placement: mapping.placement,
        redemptionId: redemption.redemptionId,
        owned,
        userName: redemption.userName,
      },
      files,
    );
  }

  private enqueue(job: AlertJob, files: readonly string[]): void {
    this.rememberPlay(job, files);
    const started = this.queue.enqueue(job);
    if (started && this.overlayCount() > 0) this.begin(job);
    else this.publish();
  }

  private begin(job: AlertJob): void {
    this.playing = true;
    if (job.owned && job.redemptionId) void this.fulfill(job.rewardId, job.redemptionId);
    this.push(job);
    if (this.stall) clearTimeout(this.stall);
    this.stall = setTimeout(() => this.finish(job.id), alertStallMs(job.maxDurationMs));
    this.ctx.log.info("alert started", { title: job.title, user: job.userName });
    this.publish();
  }

  private finish(id: string): void {
    if (this.queue.current?.id !== id) return;
    const next = this.queue.complete(id);
    this.playing = false;
    if (this.stall) clearTimeout(this.stall);
    this.stall = null;
    if (next && this.overlayCount() > 0) this.begin(next);
    else {
      this.ctx.server.broadcast({ type: "alert-stop" }, "/ws/alerts");
      this.publish();
    }
  }

  private haltAndContinue(): void {
    if (this.stall) clearTimeout(this.stall);
    this.stall = null;
    this.playing = false;
    this.ctx.server.broadcast({ type: "alert-stop" }, "/ws/alerts");
    const current = this.queue.current;
    if (current && this.overlayCount() > 0) this.begin(current);
    else this.publish();
  }

  private overlayCount(): number {
    return this.ctx.server.clientCount("/ws/alerts");
  }

  private pushCurrent(): void {
    const current = this.queue.current;
    if (current) this.push(current);
  }

  private push(job: AlertJob): void {
    const canvas = activeLayoutCanvas(path.dirname(this.ctx.settings.file), this.ctx.host.files) ?? undefined;
    this.ctx.server.broadcast(redeemAlertPlay(job, canvas), "/ws/alerts");
  }

  private async fulfill(rewardId: string, redemptionId: string): Promise<void> {
    const user = this.user();
    if (!user) return;
    try {
      await this.ctx.helix.fulfillRedemption(user.userId, rewardId, redemptionId);
    } catch (err) {
      this.ctx.log.error("could not fulfill redemption", { message: redactError(err) });
    }
  }

  private serveMedia(req: IncomingMessage, res: ServerResponse, rewardId: string, jobId: string): void {
    if (!REWARD_ID.test(rewardId)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const filePath = this.fileForMedia(rewardId, jobId);
    if (!filePath) {
      res.writeHead(404);
      res.end();
      return;
    }
    const stat = this.ctx.host.media.stat(filePath);
    if (!stat?.isFile) {
      res.writeHead(404);
      res.end();
      return;
    }
    const type = mime(filePath);
    const range = req.headers.range;
    if (range) {
      const match = /bytes=(\d+)-(\d*)/.exec(range);
      const start = match ? Number(match[1]) : 0;
      const end = match && match[2] ? Number(match[2]) : stat.size - 1;
      if (!match || start >= stat.size || end < start) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Type": type,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Cache-Control": "no-store",
      });
      this.ctx.host.media.stream(filePath, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    });
    this.ctx.host.media.stream(filePath).pipe(res);
  }

  /**
   * A request with `?job=` plays the file chosen for that redeem.
   * Without a job id, the stored `filePath` is served, which is what an older overlay asks for.
   * A missing chosen file falls back to another file in that play's pool.
   */
  private fileForMedia(rewardId: string, jobId: string): string | null {
    const mapping = this.data.mappings.find((item) => item.rewardId === rewardId);
    const played = jobId ? this.playedFiles.get(jobId) : undefined;
    const job = jobId ? this.queue.find(jobId) : null;
    const chosen = job?.rewardId === rewardId ? job : played?.rewardId === rewardId ? played : null;
    if (chosen) {
      if (this.isFile(chosen.filePath)) return chosen.filePath;
      const pool = played?.rewardId === rewardId ? played.files : mapping ? redeemSoundFiles(mapping) : [];
      return firstExistingSound(
        pool.filter((file) => file !== chosen.filePath),
        (file) => this.isFile(file),
      );
    }
    if (!mapping) return null;
    if (mapping.filePath && this.isFile(mapping.filePath)) return mapping.filePath;
    if (mapping.action !== "sound") return null;
    return firstExistingSound(
      redeemSoundFiles(mapping).filter((file) => file !== mapping.filePath),
      (file) => this.isFile(file),
    );
  }

  private isFile(filePath: string): boolean {
    if (!filePath) return false;
    const stat = this.ctx.host.media.stat(filePath);
    return !!stat?.isFile;
  }

  private rememberPlay(job: AlertJob, files: readonly string[]): void {
    this.playedFiles.set(job.id, { rewardId: job.rewardId, filePath: job.filePath, files: [...files] });
    while (this.playedFiles.size > 40) {
      const oldest = this.playedFiles.keys().next().value;
      if (oldest === undefined) break;
      this.playedFiles.delete(oldest);
    }
  }

  private hiddenList(): { id: string; title: string }[] {
    return this.data.hidden ?? [];
  }

  private isHidden(id: string): boolean {
    return !!id && this.hiddenList().some((item) => item.id === id);
  }

  private rememberHidden(id: string, title: string): void {
    if (this.isHidden(id)) return;
    this.data.hidden = [...this.hiddenList(), { id, title }];
  }

  private removeMapping(id: string, title: string): void {
    this.data.mappings = this.data.mappings.filter(
      (item) => item.rewardId !== id && !(title && !item.rewardId && sameTitle(item.title, title)),
    );
  }

  private forgetQueued(rewardId: string): void {
    if (!rewardId) return;
    this.queue.dropPending(rewardId);
    if (this.queue.current?.rewardId !== rewardId) return;
    this.queue.skip();
    this.haltAndContinue();
  }

  private mappingFor(reward: TwitchReward): RedeemMapping {
    return (
      this.data.mappings.find((item) => item.rewardId === reward.id) ??
      this.data.mappings.find((item) => sameTitle(item.title, reward.title)) ?? {
        rewardId: reward.id,
        title: reward.title,
        action: "none",
        filePath: "",
        volume: 100,
        maxDurationMs: null,
        enabled: true,
      }
    );
  }

  private publish(): void {
    this.emit({ type: "redeems", redeems: this.snapshot() });
  }

  private emit(event: WithoutSeq<AppEvent>): void {
    this.ctx.emit(event);
  }

  private requireUser(): { userId: string } {
    const user = this.user();
    if (!user) throw new Error("Log in with Twitch first.");
    return user;
  }

  private requireManage(): void {
    const auth = this.ctx.auth.state();
    if (!auth.loggedIn || auth.missingScopes.includes("channel:manage:redemptions")) {
      throw new Error(`Log in again to let ${brand.displayName} create and edit its own rewards.`);
    }
  }

  private user(): { userId: string } | null {
    const auth = this.ctx.auth.state();
    return auth.loggedIn && auth.userId ? { userId: auth.userId } : null;
  }
}

/** The redeem frame OBS already understands. Field names and values stay as they are. */
export function redeemAlertPlay(job: AlertJob, canvas?: { width: number; height: number }): {
  type: "alert-play";
  job: {
    id: string;
    rewardId: string;
    title: string;
    media: "video" | "audio" | "image";
    volume: number;
    maxDurationMs: number | null;
    box: ReturnType<typeof placementBox> | null;
  };
} {
  const media = mediaKind(job.filePath, job.action);
  return {
    type: "alert-play",
    job: {
      id: job.id,
      rewardId: job.rewardId,
      title: job.title,
      media,
      volume: job.volume / 100,
      maxDurationMs: job.maxDurationMs,
      box: media === "audio" ? null : placementBox(normalizePlacement(job.placement), 16 / 9, canvas),
    },
  };
}

function mediaKind(filePath: string, action: "video" | "sound"): "video" | "audio" | "image" {
  if (path.extname(filePath).toLowerCase() === ".gif") return "image";
  return action === "sound" ? "audio" : "video";
}

function mime(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case ".mp4":
    case ".m4v":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mkv":
      return "video/x-matroska";
    case ".gif":
      return "image/gif";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".ogg":
      return "audio/ogg";
    case ".flac":
      return "audio/flac";
    case ".m4a":
      return "audio/mp4";
    default:
      return "application/octet-stream";
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const body = await readBodyBuffer(req, 20_000);
    if (!body) return {};
    return JSON.parse(body.toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}
