/**
 * Clip player for the alerts page. The page receives a local id, never a signed URL.
 * Clean video falls back to Twitch's embed when the file will not play.
 */

declare global {
  interface Window {
    __scAlertBusy?: boolean;
    __scActionBusy?: boolean;
    __scSpeechBusy?: boolean;
    __scClipBusy?: boolean;
    __scAlertHeld?: unknown;
    __layoutShoutoutHidden?: boolean;
  }
}

interface QueuedPlay extends PlayMessage {
  begunAt: number;
  sawSpeech: boolean;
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
  expectSpeech?: unknown;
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
  let token = 0;
  let playing = false;
  let endTimer = 0;
  const waiting: QueuedPlay[] = [];

  function setVolume(next: number): void {
    volume = Math.max(0, Math.min(1, Number(next) || 0));
    if (video.src) video.volume = volume;
  }

  function stageBusy(): boolean {
    return window.__scAlertBusy === true || window.__scActionBusy === true || window.__scSpeechBusy === true;
  }

  function reveal(): void {
    stage.style.display = window.__layoutShoutoutHidden ? "none" : "block";
  }

  function conceal(): void {
    clearTimeout(endTimer);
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

  function start(message: PlayMessage): void {
    const mine = ++token;
    const id = typeof message.id === "string" ? message.id : "";
    clearTimeout(endTimer);
    video.onended = null;
    video.onerror = null;
    video.pause();
    video.removeAttribute("src");
    frame.removeAttribute("src");
    playing = true;
    window.__scClipBusy = true;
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
      video.volume = volume;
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

  function speechSettled(message: QueuedPlay): boolean {
    if (message.expectSpeech !== true) return true;
    if (window.__scSpeechBusy === true) {
      message.sawSpeech = true;
      return false;
    }
    return message.sawSpeech || Date.now() - message.begunAt > 2000;
  }

  function pump(): void {
    if (playing) return;
    const message = waiting[0];
    if (!message) return;
    if (message.begunAt === 0) message.begunAt = Date.now();
    if (stageBusy() || !speechSettled(message)) {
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
      if (message.type !== "shoutout-play") return false;
      if (waiting.length >= 5) waiting.shift();
      waiting.push({ ...message, begunAt: 0, sawSpeech: false });
      pump();
      return true;
    },
  };
}
