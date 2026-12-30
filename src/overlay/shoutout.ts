/**
 * Clip player for the alerts page. The page receives a local id, never a signed URL.
 * Clean video falls back to Twitch's embed when the file will not play.
 * Each clip is measured once. That gain stays for the whole clip.
 * If the file cannot be read, the clip still plays at unity gain, then the slider,
 * with the limiter left in place. If the audio graph cannot be built, the clip
 * plays at the slider on the element.
 */

import { CLIP_LIMITER_CEILING_DB, cachedClipGain, loadClipGain, type ClipPcm } from "../shared/clip-loudness.ts";
import { withDocTicket } from "../shared/media-ticket.ts";
import type { PageTicketSet } from "../shared/page-tickets.ts";
import { CLIP_SPEECH_WAIT_MS } from "../shared/presentation-lock.ts";
import { readClipPlacement, type ClipPlacement } from "../shared/shoutout-box.ts";

declare global {
  interface Window {
    __scAlertBusy?: boolean;
    __scActionBusy?: boolean;
    __scSpeechBusy?: boolean;
    __scStreamAlertBusy?: boolean;
    __scClipBusy?: boolean;
    __scAlertHeld?: unknown;
    __layoutShoutoutHidden?: boolean;
    __scPlaceShoutoutStage?: () => void;
  }
}

interface QueuedPlay extends PlayMessage {
  /** -1 until the clip is waiting on speech or an alert. */
  begunAt: number;
}

interface PlayMessage {
  type?: string;
  id?: unknown;
  mode?: unknown;
  slug?: unknown;
  durationMs?: unknown;
  displayName?: unknown;
  login?: unknown;
  title?: unknown;
  volume?: unknown;
  normalize?: unknown;
  placement?: unknown;
  expectSpeech?: unknown;
}

interface ClipGraph {
  context: AudioContext;
  level: GainNode;
  user: GainNode;
  limiter: DynamicsCompressorNode;
}

export function installShoutoutPlayer(options: {
  clipPrefix: string;
  donePath: string;
  /** The current alerts ticket, for the DONE side door (design §8). */
  ticket?: () => string;
  /** The page's ticket set; its `doc` entry credentials clean-video media (W3.4). */
  tickets?: () => PageTicketSet;
  onIdle: () => void;
}): { handle(message: PlayMessage): boolean; setVolume(volume: number): void } {
  const stage = document.createElement("div");
  stage.id = "shoutout-stage";
  const video = document.createElement("video");
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  const frame = document.createElement("iframe");
  frame.title = "Clip";
  frame.allow = "autoplay; fullscreen";
  frame.setAttribute("allowfullscreen", "");
  const card = document.createElement("div");
  card.className = "shoutout-card";
  const name = document.createElement("div");
  name.className = "shoutout-name";
  const channel = document.createElement("div");
  channel.className = "shoutout-channel";
  const title = document.createElement("div");
  title.className = "shoutout-title";
  card.append(name, channel, title);
  stage.append(video, frame, card);
  document.body.append(stage);

  let volume = 1;
  let normalize = true;
  let placement: ClipPlacement = { kind: "default" };
  let token = 0;
  let playing = false;
  let endTimer = 0;
  let graph: ClipGraph | null = null;
  let graphFailed = false;
  let graphPending = false;
  let levelToken = 0;
  let clipUrl = "";
  let clipSlug = "";
  const waiting: QueuedPlay[] = [];

  function setVolume(next: number): void {
    volume = Math.max(0, Math.min(1, Number(next) || 0));
    if (graph) graph.user.gain.value = volume;
    else if (video.src) video.volume = volume;
  }

  function stageBusy(): boolean {
    return window.__scAlertBusy === true || window.__scActionBusy === true || window.__scSpeechBusy === true || window.__scStreamAlertBusy === true;
  }

  function framed(): boolean {
    return stage.parentElement?.id === "shoutout-frame";
  }

  function applyPlacement(): void {
    if (framed()) return;
    if (placement.kind !== "box") {
      stage.style.position = "";
      stage.style.left = "";
      stage.style.top = "";
      stage.style.width = "";
      stage.style.height = "";
      stage.style.transform = "";
      stage.style.maxWidth = "";
      return;
    }
    stage.style.position = "absolute";
    stage.style.left = `${placement.x}px`;
    stage.style.top = `${placement.y}px`;
    stage.style.width = `${placement.width}px`;
    stage.style.height = `${placement.height}px`;
    stage.style.transform = "none";
    stage.style.maxWidth = "none";
  }

  window.__scPlaceShoutoutStage = applyPlacement;

  function reveal(): void {
    stage.style.display = window.__layoutShoutoutHidden ? "none" : "block";
  }

  function clipKeys(): string[] {
    const keys: string[] = [];
    if (clipSlug) keys.push(`slug:${clipSlug}`);
    if (clipUrl) keys.push(`url:${clipUrl}`);
    return keys;
  }

  function applyGain(gain: number, request: number): void {
    if (request !== levelToken || !graph || !normalize) return;
    try {
      graph.level.gain.value = Number.isFinite(gain) && gain > 0 ? gain : 1;
    } catch {
      // The graph was closed while the clip was being measured.
    }
  }

  async function readClipPcm(url: string, context: AudioContext): Promise<ClipPcm> {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Clip audio could not be read.");
    const bytes = await response.arrayBuffer();
    const audio = await context.decodeAudioData(bytes.slice(0));
    const channels: Float32Array[] = [];
    for (let index = 0; index < audio.numberOfChannels; index += 1) {
      channels.push(Float32Array.from(audio.getChannelData(index)));
    }
    if (channels.length === 0 || !(audio.sampleRate > 0)) throw new Error("Clip audio was empty.");
    return { sampleRate: audio.sampleRate, channels };
  }

  function measureClip(): void {
    const url = clipUrl;
    const keys = clipKeys();
    if (!url || !graph || !normalize || keys.length === 0) return;
    const request = ++levelToken;
    const known = cachedClipGain(keys);
    if (known !== undefined) {
      graph.level.gain.value = known;
      return;
    }
    graph.level.gain.value = 1;
    const context = graph.context;
    void loadClipGain(keys, () => readClipPcm(url, context)).then((gain) => {
      applyGain(gain, request);
    });
  }

  function routeOutput(): void {
    if (!graph) return;
    try {
      graph.user.disconnect();
    } catch {
      // The gain is not connected yet.
    }
    try {
      graph.limiter.disconnect();
    } catch {
      // The limiter is not connected yet.
    }
    if (normalize) {
      graph.user.connect(graph.limiter);
      graph.limiter.connect(graph.context.destination);
      return;
    }
    graph.level.gain.value = 1;
    graph.user.connect(graph.context.destination);
  }

  function finishGraph(context: AudioContext): ClipGraph | null {
    let source: MediaElementAudioSourceNode | null = null;
    try {
      source = context.createMediaElementSource(video);
      const level = context.createGain();
      level.gain.value = 1;
      const user = context.createGain();
      user.gain.value = volume;
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = CLIP_LIMITER_CEILING_DB;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.2;
      source.connect(level);
      level.connect(user);
      graph = { context, level, user, limiter };
      routeOutput();
      video.volume = 1;
      return graph;
    } catch {
      if (source) {
        try {
          source.disconnect();
        } catch {
          // The source never connected.
        }
        try {
          source.connect(context.destination);
        } catch {
          // The element keeps its own output when the source was not created.
        }
      } else {
        void context.close().catch(() => undefined);
      }
      graph = null;
      graphFailed = true;
      video.volume = volume;
      return null;
    }
  }

  function ensureGraph(): ClipGraph | null {
    if (graph) return graph;
    if (graphFailed || graphPending || typeof AudioContext !== "function") {
      if (!graphPending) graphFailed = true;
      return null;
    }
    let context: AudioContext;
    try {
      context = new AudioContext();
    } catch {
      graphFailed = true;
      return null;
    }
    if (context.state === "running") return finishGraph(context);
    // A suspended context would silence the element once it is captured.
    // Keep the slider volume until the context is actually running.
    graphPending = true;
    void context.resume().then(() => {
      graphPending = false;
      if (graph || graphFailed) {
        void context.close().catch(() => undefined);
        return;
      }
      if (context.state !== "running") {
        graphFailed = true;
        void context.close().catch(() => undefined);
        video.volume = volume;
        return;
      }
      const built = finishGraph(context);
      if (built && playing && normalize && video.style.display !== "none") {
        built.level.gain.value = 1;
        built.user.gain.value = volume;
        measureClip();
      }
    }).catch(() => {
      graphPending = false;
      graphFailed = true;
      void context.close().catch(() => undefined);
      video.volume = volume;
    });
    return null;
  }

  function armAudio(): void {
    if (!normalize) {
      levelToken += 1;
      if (graph) {
        graph.level.gain.value = 1;
        graph.user.gain.value = volume;
        video.volume = 1;
        routeOutput();
      } else {
        video.volume = volume;
      }
      return;
    }
    const current = ensureGraph();
    if (!current) {
      video.volume = volume;
      return;
    }
    current.level.gain.value = 1;
    current.user.gain.value = volume;
    video.volume = 1;
    routeOutput();
    measureClip();
  }

  function conceal(): void {
    clearTimeout(endTimer);
    levelToken += 1;
    clipUrl = "";
    clipSlug = "";
    video.onended = null;
    video.onerror = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
    frame.removeAttribute("src");
    stage.style.display = "none";
    name.textContent = "";
    channel.textContent = "";
    title.textContent = "";
  }

  function postDone(id: string): void {
    if (!/^[a-f0-9]{32}$/.test(id)) return;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const ticket = options.ticket ? options.ticket() : "";
    if (ticket) headers["X-Overlay-Ticket"] = ticket;
    fetch(options.donePath, {
      method: "POST",
      headers,
      body: JSON.stringify({ id }),
    }).catch(function () {});
  }

  function release(): void {
    playing = false;
    window.__scClipBusy = false;
    conceal();
    options.onIdle();
    pump();
  }

  function showEmbed(message: PlayMessage, mine: number, id: string): void {
    levelToken += 1;
    const slug = typeof message.slug === "string" ? message.slug : "";
    if (!slug) {
      postDone(id);
      release();
      return;
    }
    video.onended = null;
    video.onerror = null;
    video.pause();
    video.removeAttribute("src");
    video.style.display = "none";
    frame.style.display = "block";
    const parent = location.hostname || "localhost";
    frame.src = `https://clips.twitch.tv/embed?clip=${encodeURIComponent(slug)}&parent=${encodeURIComponent(parent)}&autoplay=true`;
    reveal();
    const duration = Math.max(1000, Math.min(600000, Number(message.durationMs) || 60000));
    endTimer = setTimeout(function () {
      if (mine !== token) return;
      postDone(id);
      release();
    }, duration) as unknown as number;
  }

  function rememberLook(message: PlayMessage): void {
    if (typeof message.volume === "number" && Number.isFinite(message.volume)) setVolume(message.volume);
    if (typeof message.normalize === "boolean") normalize = message.normalize;
    if (message.placement !== undefined) {
      placement = readClipPlacement(message.placement);
      applyPlacement();
    }
  }

  function start(message: PlayMessage): void {
    const mine = ++token;
    const id = typeof message.id === "string" ? message.id : "";
    clearTimeout(endTimer);
    levelToken += 1;
    video.onended = null;
    video.onerror = null;
    video.pause();
    video.removeAttribute("src");
    frame.removeAttribute("src");
    playing = true;
    window.__scClipBusy = true;
    rememberLook(message);
    name.textContent = typeof message.displayName === "string" ? message.displayName : "";
    const login = typeof message.login === "string" ? message.login : "";
    channel.textContent = login ? `@${login}` : "";
    title.textContent = typeof message.title === "string" ? message.title : "";
    const finish = function () {
      if (mine !== token) return;
      postDone(id);
      release();
    };
    if (message.mode === "video" && /^[a-f0-9]{32}$/.test(id)) {
      clipSlug = typeof message.slug === "string" ? message.slug.trim() : "";
      clipUrl = withDocTicket(options.clipPrefix + id, options.tickets ? options.tickets() : null);
      frame.style.display = "none";
      video.style.display = "block";
      video.onended = finish;
      video.onerror = function () {
        video.onerror = null;
        video.onended = null;
        if (mine !== token) return;
        showEmbed(message, mine, id);
      };
      video.src = clipUrl;
      armAudio();
      reveal();
      video.play().catch(function () {
        if (mine !== token) return;
        showEmbed(message, mine, id);
      });
      return;
    }
    clipUrl = "";
    clipSlug = "";
    showEmbed(message, mine, id);
  }

  function pump(): void {
    if (playing) return;
    const message = waiting[0];
    if (!message) return;
    if (message.begunAt < 0) message.begunAt = Date.now();
    // The desk already waits on the speech lock. This is the backstop for audio
    // that is still marked busy, and it gives up so a stuck flag cannot pin the clip.
    if (stageBusy() && Date.now() - message.begunAt < CLIP_SPEECH_WAIT_MS) {
      setTimeout(pump, 100);
      return;
    }
    waiting.shift();
    start(message);
  }

  function stopAll(): void {
    token += 1;
    waiting.length = 0;
    playing = false;
    window.__scClipBusy = false;
    conceal();
    options.onIdle();
  }

  return {
    setVolume,
    handle(message: PlayMessage): boolean {
      if (message.type === "shoutout-stop") {
        stopAll();
        return true;
      }
      if (message.type === "shoutout-look") {
        const was = normalize;
        rememberLook(message);
        const showing = playing && video.style.display !== "none";
        if (typeof message.normalize === "boolean" && message.normalize !== was && showing) armAudio();
        else if (normalize === false) {
          levelToken += 1;
          if (graph) {
            graph.level.gain.value = 1;
            routeOutput();
          }
        }
        return true;
      }
      if (message.type !== "shoutout-play") return false;
      if (waiting.length >= 5) waiting.shift();
      waiting.push({ ...message, begunAt: -1 });
      pump();
      return true;
    },
  };
}
