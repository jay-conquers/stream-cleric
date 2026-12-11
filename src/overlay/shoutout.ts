/**
 * Clip player for the alerts page. The page receives a local id, never a signed URL.
 * Clean video falls back to Twitch's embed when the file will not play.
 * Loudness is measured while the clip plays. If that graph cannot be built, the
 * clip still starts at the shoutout slider.
 */

import { initialLoudness, stepLoudness, type LoudnessState } from "../shared/clip-loudness.ts";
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
  analyser: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
}

export function installShoutoutPlayer(options: {
  clipPrefix: string;
  donePath: string;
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
  let loudness: LoudnessState = initialLoudness();
  let tickHandle = 0;
  let lastTick = 0;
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

  function stopTick(): void {
    cancelAnimationFrame(tickHandle);
    tickHandle = 0;
    lastTick = 0;
  }

  function startTick(): void {
    if (tickHandle || !graph) return;
    const loop = (now: number) => {
      tickHandle = requestAnimationFrame(loop);
      const current = graph;
      if (!current || !normalize || !playing) return;
      const dt = lastTick ? Math.min(0.25, (now - lastTick) / 1000) : 0.05;
      lastTick = now;
      try {
        current.analyser.getFloatTimeDomainData(current.samples);
        loudness = stepLoudness(loudness, current.samples, dt);
        current.level.gain.value = loudness.gain;
      } catch {
        current.level.gain.value = 1;
        stopTick();
      }
    };
    tickHandle = requestAnimationFrame(loop);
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
      const shelf = context.createBiquadFilter();
      shelf.type = "highshelf";
      shelf.frequency.value = 1500;
      shelf.gain.value = 4;
      const highpass = context.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 60;
      highpass.Q.value = 0.5;
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0;
      const mute = context.createGain();
      mute.gain.value = 0;
      source.connect(shelf);
      shelf.connect(highpass);
      highpass.connect(analyser);
      analyser.connect(mute);
      mute.connect(context.destination);
      const level = context.createGain();
      level.gain.value = 1;
      const user = context.createGain();
      user.gain.value = volume;
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.2;
      source.connect(level);
      level.connect(user);
      graph = { context, level, user, limiter, analyser, samples: new Float32Array(analyser.fftSize) };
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
        loudness = initialLoudness();
        built.level.gain.value = 1;
        built.user.gain.value = volume;
        startTick();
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
    loudness = initialLoudness();
    if (!normalize) {
      if (graph) {
        graph.level.gain.value = 1;
        graph.user.gain.value = volume;
        video.volume = 1;
        routeOutput();
      } else {
        video.volume = volume;
      }
      stopTick();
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
    startTick();
  }

  function conceal(): void {
    clearTimeout(endTimer);
    stopTick();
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
    fetch(options.donePath, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
    stopTick();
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
    stopTick();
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
      frame.style.display = "none";
      video.style.display = "block";
      armAudio();
      video.onended = finish;
      video.onerror = function () {
        video.onerror = null;
        video.onended = null;
        if (mine !== token) return;
        showEmbed(message, mine, id);
      };
      video.src = options.clipPrefix + id;
      reveal();
      video.play().catch(function () {
        if (mine !== token) return;
        showEmbed(message, mine, id);
      });
      return;
    }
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
          if (graph) {
            graph.level.gain.value = 1;
            routeOutput();
          }
          stopTick();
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
