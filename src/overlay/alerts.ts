/**
 * Browser script for /overlay/alerts and the alerts layer of /overlay.
 * Paths are scToken* identifiers. The overlay server replaces them with JSON strings.
 */
import {
  ALERT_SOCKET_PING_MS,
  alertSocketRetryDelay,
  alertSocketShouldDrop,
  type AlertSocketPhase,
} from "./alert-socket.ts";
import { scLoadFaces, scPaint } from "./fonts.ts";
import { installShoutoutPlayer } from "./shoutout.ts";
import { applyTicketRefresh, socketStatusProbePath, ticketFor, withSocketTicket } from "../shared/page-tickets.ts";
import { withDocTicket } from "../shared/media-ticket.ts";
import { socketFailureAction, authFailedMessageTrusted } from "../shared/overlay-auth-recovery.ts";

declare const scTokenFontList: string;
declare const scTokenFontPrefix: string;
declare const scTokenDonePath: string;
declare const scTokenLogPath: string;
declare const scTokenConnectionPath: string;
declare const scTokenMediaPath: string;
declare const scTokenClipPath: string;
declare const scTokenSoundPath: string;
declare const scTokenTimerSoundPath: string;
declare const scTokenSocketPath: string;
declare const scTokenShoutoutPrefix: string;
declare const scTokenShoutoutDone: string;
declare const scTokenTickets: Record<string, string>;

interface AlertBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface AlertJob {
  id?: string;
  rewardId?: string;
  media?: string;
  visual?: string;
  visualClip?: string;
  soundClip?: string;
  fade?: boolean;
  volume?: unknown;
  box?: AlertBox | null;
  maxDurationMs?: number;
  title?: unknown;
  user?: unknown;
  amount?: unknown;
  text?: unknown;
  clip?: unknown;
  type?: string;
  durationMs?: number;
  timerId?: string;
}

interface AlertMessage {
  type?: string;
  overlayHash?: string;
  fontId?: unknown;
  smoothing?: unknown;
  alerts?: unknown;
  shoutouts?: unknown;
  job?: AlertJob;
  id?: unknown;
  volume?: unknown;
  timerId?: unknown;
}

(function () {
scLoadFaces(scTokenFontList, scTokenFontPrefix, function () { paintAlertCaption(); });
var scTickets: Record<string, string> = scTokenTickets;

function alertHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...extra };
  const ticket = ticketFor(scTickets, "alerts");
  if (ticket) headers["X-Overlay-Ticket"] = ticket;
  return headers;
}
const OVERLAY_HASH = "__HASH__";
const OVERLAY_VERSION = "__VERSION__";
const video = document.createElement("video");
video.playsInline = true;
video.style.objectFit = "contain";
const image = document.createElement("img");
image.alt = "";
image.style.objectFit = "contain";
const audio = document.createElement("audio");
const actionAudio = document.createElement("audio");
const actionImage = document.createElement("img");
actionImage.alt = "";
actionImage.className = "action-clip";
const actionVideo = document.createElement("video");
actionVideo.className = "action-clip";
actionVideo.playsInline = true;
const actionCaption = document.createElement("div");
actionCaption.className = "action-caption";
var alertFontId = "";
var alertSmoothing = true;
var streamCaption: HTMLElement | null = null;
function paintAlertCaption(): void {
  scPaint(actionCaption, alertFontId, 42, alertSmoothing, 42);
  actionCaption.style.fontWeight = "600";
  actionCaption.style.textAlign = "center";
  if (!streamCaption) return;
  scPaint(streamCaption, alertFontId, 42, alertSmoothing, 42);
  streamCaption.style.fontWeight = "600";
  streamCaption.style.textAlign = "center";
}
const timerAudio = document.createElement("audio");
const streamAlert = document.createElement("div");
streamAlert.className = "stream-alert";
streamAlert.style.position = "absolute";
streamAlert.style.left = "50%";
streamAlert.style.top = "12%";
streamAlert.style.width = "640px";
streamAlert.style.maxWidth = "80%";
streamAlert.style.transform = "translateX(-50%)";
streamAlert.style.textAlign = "center";
streamAlert.style.opacity = "0";
streamAlert.style.zIndex = "3";
streamAlert.style.display = "none";
const streamVisual = document.createElement("img");
streamVisual.alt = "";
streamVisual.style.width = "100%";
streamVisual.style.maxHeight = "480px";
streamVisual.style.objectFit = "contain";
const streamVideo = document.createElement("video");
streamVideo.playsInline = true;
streamVideo.style.width = "100%";
streamVideo.style.maxHeight = "480px";
streamVideo.style.objectFit = "contain";
const streamAudio = document.createElement("audio");
const streamText = document.createElement("div");
streamCaption = streamText;
streamText.className = "stream-alert-text";
streamText.style.color = "#fff";
streamText.style.fontWeight = "600";
streamText.style.marginTop = "12px";
streamText.style.textShadow = "0 2px 6px #000";
streamAlert.append(streamVisual, streamVideo, streamText, streamAudio);
document.body.append(video, image, audio, actionAudio, actionImage, actionVideo, actionCaption, timerAudio, streamAlert);
paintAlertCaption();
let jobId = "";
let cutoff = 0;
let reloading = false;
var alertMaster = 1;

function setMixedVolume(el: HTMLMediaElement, raw: unknown): void {
  var level = Math.max(0, Math.min(1, Number(raw) || 0));
  el.dataset.raw = String(level);
  el.volume = Math.max(0, Math.min(1, level * alertMaster));
}

function applyAlertMaster(): void {
  [video, audio, actionAudio, actionVideo].forEach(function (el) {
    if (!el.dataset.raw) return;
    el.volume = Math.max(0, Math.min(1, Number(el.dataset.raw) * alertMaster));
  });
}

function hide(): void {
  clearTimeout(cutoff);
  video.pause();
  audio.pause();
  video.removeAttribute("src");
  audio.removeAttribute("src");
  image.removeAttribute("src");
  video.load();
  jobId = "";
  window.__scAlertBusy = false;
}

function finish(): void {
  const id = jobId;
  hide();
  if (!id) return;
  fetch(scTokenDonePath, {
    method: "POST",
    headers: alertHeaders(),
    body: JSON.stringify({ id: id })
  }).catch(function () {});
}

function place(el: HTMLElement, box: AlertBox | null | undefined): void {
  el.style.position = "absolute";
  el.style.objectFit = "contain";
  el.style.margin = "0";
  el.style.maxWidth = "none";
  el.style.maxHeight = "none";
  if (!box) {
    el.style.left = "50%";
    el.style.top = "50%";
    el.style.width = "100%";
    el.style.height = "100%";
    el.style.transform = "translate(-50%, -50%)";
    return;
  }
  el.style.transform = "none";
  el.style.left = box.left + "px";
  el.style.top = box.top + "px";
  el.style.width = box.width + "px";
  el.style.height = box.height + "px";
}

function reportMissingBox(job: AlertJob): void {
  fetch(scTokenLogPath, {
    method: "POST",
    headers: alertHeaders(),
    body: JSON.stringify({
      message: "alert played with no placement box",
      overlayHash: OVERLAY_HASH,
      version: OVERLAY_VERSION,
      jobId: job && job.id ? job.id : ""
    })
  }).catch(function () {});
}

function play(job: AlertJob): void {
  if (window.__scClipBusy) {
    window.__scAlertHeld = job;
    return;
  }
  window.__scAlertHeld = undefined;
  hide();
  window.__scAlertBusy = true;
  jobId = job.id as string;
  const url = withDocTicket(scTokenMediaPath + encodeURIComponent(job.rewardId as string) + "?job=" + encodeURIComponent(job.id as string), scTickets);
  const volume = Math.max(0, Math.min(1, Number(job.volume) || 0));
  const el = job.media === "audio" ? audio : job.media === "image" ? image : video;
  if (el !== audio) {
    if (!job.box) {
      place(el, null);
      reportMissingBox(job);
    } else {
      place(el, job.box);
    }
  }
  if (el !== image) {
    const media = el as HTMLMediaElement;
    setMixedVolume(media, volume);
    media.src = url;
    media.play().catch(function () { finish(); });
    media.onended = finish;
    media.onerror = finish;
  } else {
    image.src = url;
  }
  const limit = job.media === "image" ? (job.maxDurationMs || 5000) : job.maxDurationMs;
  if (limit) cutoff = setTimeout(finish, limit) as unknown as number;
}

var actionQueue: AlertJob[] = [];
var actionBusy = false;
var actionToken = 0;
var actionTimer = 0;

function clearActionClip(): void {
  clearTimeout(actionTimer);
  actionAudio.pause();
  actionVideo.pause();
  actionAudio.removeAttribute("src");
  actionVideo.removeAttribute("src");
  actionImage.removeAttribute("src");
  actionImage.style.display = "none";
  actionVideo.style.display = "none";
  actionCaption.textContent = "";
}

function enqueueAction(job: AlertJob | null | undefined): void {
  if (!job) return;
  while (actionQueue.length >= 4) actionQueue.shift();
  actionQueue.push(job);
  if (!actionBusy) nextAction();
}

function captionHas(title: string, part: unknown): boolean {
  if (typeof part !== "string" || !part) return true;
  var words = String(title).split(/[^A-Za-z0-9]+/);
  var bits = part.split(/[^A-Za-z0-9]+/).filter(function (bit) { return bit; });
  if (!bits.length) return false;
  for (var i = 0; i <= words.length - bits.length; i++) {
    var same = true;
    for (var j = 0; j < bits.length; j++) if (words[i + j] !== bits[j]) same = false;
    if (same) return true;
  }
  return false;
}

function nextAction(): void {
  if (window.__scClipBusy) {
    setTimeout(nextAction, 200);
    return;
  }
  var job = actionQueue.shift();
  actionToken += 1;
  var token = actionToken;
  clearActionClip();
  if (!job) {
    actionBusy = false;
    window.__scActionBusy = false;
    return;
  }
  actionBusy = true;
  window.__scActionBusy = true;
  var title = typeof job.title === "string" ? job.title : "";
  var extras = [job.user, job.amount, job.text].filter(function (part) { return !captionHas(title, part); });
  actionCaption.textContent = [title].concat(extras as string[]).filter(function (part) { return part; }).join(" ");
  var duration = Math.max(1000, Math.min(30000, Number(job.durationMs) || 5000));
  var advance = function () {
    if (token !== actionToken) return;
    nextAction();
  };
  actionTimer = setTimeout(advance, duration) as unknown as number;
  var clip = typeof job.clip === "string" ? job.clip : (typeof job.id === "string" ? job.id : "");
  if (!/^[a-f0-9]{32}$/.test(clip)) return;
  var media = job.media === "image" || job.media === "video" || job.media === "audio" ? job.media : "audio";
  if (media === "image") {
    placeAction(actionImage, job.box);
    actionImage.onerror = advance;
    actionImage.src = scTokenClipPath + clip;
    return;
  }
  var el = media === "video" ? actionVideo : actionAudio;
  if (media === "video") placeAction(actionVideo, job.box);
  el.onended = advance;
  el.onerror = advance;
  setMixedVolume(el, Math.max(0, Math.min(1, Number(job.volume) || 0)));
  el.src = (media === "audio" && job.type === "action-sound" ? scTokenSoundPath : scTokenClipPath) + clip;
  el.play().catch(advance);
}

function placeAction(el: HTMLElement, box: AlertBox | null | undefined): void {
  el.style.display = "block";
  if (!box) {
    el.style.position = "";
    el.style.left = "";
    el.style.top = "";
    el.style.width = "";
    el.style.height = "";
    el.style.transform = "";
    return;
  }
  el.style.position = "absolute";
  el.style.left = box.left + "px";
  el.style.top = box.top + "px";
  el.style.width = box.width + "px";
  el.style.height = box.height + "px";
  el.style.transform = "none";
}

function playActionSound(message: AlertMessage | null | undefined): void {
  if (!message || typeof message.id !== "string") return;
  enqueueAction({ type: "action-sound", media: "audio", id: message.id, volume: message.volume, durationMs: 30000 });
}

var streamToken = 0;
var streamTimer = 0;

function hideStreamAlert(): void {
  clearTimeout(streamTimer);
  streamVisual.removeAttribute("src");
  streamVideo.pause();
  streamVideo.removeAttribute("src");
  streamAudio.pause();
  streamAudio.removeAttribute("src");
  streamText.textContent = "";
  streamAlert.style.display = "none";
  streamAlert.style.opacity = "0";
  window.__scStreamAlertBusy = false;
}

function showStreamAlert(message: AlertJob | null | undefined): void {
  if (!message) return;
  streamToken += 1;
  var token = streamToken;
  hideStreamAlert();
  window.__scStreamAlertBusy = true;
  streamAlert.style.display = "block";
  streamText.textContent = typeof message.text === "string" ? message.text : (typeof message.title === "string" ? message.title : "");
  var fade = message.fade !== false;
  streamAlert.style.transition = fade ? "opacity 0.25s ease" : "none";
  streamAlert.style.opacity = "0";
  var clip = typeof message.visualClip === "string" ? message.visualClip : "";
  var sound = typeof message.soundClip === "string" ? message.soundClip : "";
  if (/^[a-f0-9]{32}$/.test(clip)) {
    var el = message.visual === "video" ? streamVideo : streamVisual;
    el.src = scTokenClipPath + clip;
    if (message.visual === "video") {
      setMixedVolume(streamVideo, message.volume);
      streamVideo.play().catch(function () {});
    }
  }
  if (/^[a-f0-9]{32}$/.test(sound)) {
    setMixedVolume(streamAudio, message.volume);
    streamAudio.src = scTokenClipPath + sound;
    streamAudio.play().catch(function () {});
  }
  if (fade) {
    requestAnimationFrame(function () {
      if (token === streamToken) streamAlert.style.opacity = "1";
    });
  } else {
    streamAlert.style.opacity = "1";
  }
  var duration = Math.max(1000, Math.min(30000, Number(message.durationMs) || 6000));
  streamTimer = setTimeout(function () {
    if (token !== streamToken) return;
    streamAlert.style.opacity = "0";
    setTimeout(function () {
      if (token === streamToken) hideStreamAlert();
    }, fade ? 250 : 0);
  }, duration) as unknown as number;
}

function playOverlayAlert(message: AlertJob | null | undefined): void {
  if (!message) return;
  enqueueAction(message);
}

var timerQueue: AlertMessage[] = [];
var timerBusy = false;
var timerToken = 0;
var timerCurrentId = "";

function stopTimerAudio(timerId: unknown): void {
  var selective = typeof timerId === "string" && timerId.length > 0;
  if (selective) {
    timerQueue = timerQueue.filter(function (item) { return item.timerId !== timerId; });
    if (timerCurrentId !== timerId) return;
  } else {
    timerQueue = [];
  }
  timerToken += 1;
  timerCurrentId = "";
  timerBusy = false;
  timerAudio.pause();
  timerAudio.removeAttribute("src");
  timerAudio.load();
  if (timerQueue.length) nextTimerAudio();
}

function playTimerAudio(message: AlertMessage | null | undefined): void {
  if (!message || typeof message.id !== "string" || !/^[a-f0-9]{32}$/.test(message.id)) return;
  if (timerQueue.length >= 8) timerQueue.shift();
  timerQueue.push(message);
  if (!timerBusy) nextTimerAudio();
}

function nextTimerAudio(): void {
  var message = timerQueue.shift();
  timerToken += 1;
  var mine = timerToken;
  if (!message) {
    timerBusy = false;
    timerCurrentId = "";
    timerAudio.removeAttribute("src");
    return;
  }
  timerBusy = true;
  timerCurrentId = typeof message.timerId === "string" ? message.timerId : "";
  var advance = function () {
    if (mine === timerToken) nextTimerAudio();
  };
  timerAudio.onended = null;
  timerAudio.onerror = null;
  timerAudio.pause();
  timerAudio.volume = Math.max(0, Math.min(1, Number(message.volume) || 0));
  timerAudio.src = scTokenTimerSoundPath + (message.id as string);
  timerAudio.onended = advance;
  timerAudio.onerror = advance;
  timerAudio.play().catch(advance);
}

const shoutout = installShoutoutPlayer({
  clipPrefix: scTokenShoutoutPrefix,
  donePath: scTokenShoutoutDone,
  ticket: function () { return ticketFor(scTickets, "alerts"); },
  tickets: function () { return scTickets; },
  onIdle: function () {
    const held = window.__scAlertHeld;
    window.__scAlertHeld = undefined;
    if (held) play(held as AlertJob);
    if (!actionBusy && actionQueue.length) nextAction();
  },
});

let socket: WebSocket | null = null;
let generation = 0;
let phase: AlertSocketPhase = "idle";
let retryAttempt = 0;
let retryTimer = 0;
let openedAt = 0;
let lastRx = 0;
let lastPing = 0;
let reloadArmed = false;
let lastReloadAt = 0;

function reportSocket(event: string, extra: { code?: number; reason?: string }): void {
  fetch(scTokenConnectionPath, {
    method: "POST",
    headers: alertHeaders(),
    body: JSON.stringify({
      event: event,
      attempt: retryAttempt,
      code: typeof extra.code === "number" ? extra.code : 0,
      reason: typeof extra.reason === "string" ? extra.reason : "",
    }),
  }).catch(function () {});
}

function retireSocket(): void {
  generation += 1;
  const current = socket;
  socket = null;
  phase = "idle";
  if (!current) return;
  current.onopen = null;
  current.onmessage = null;
  current.onerror = null;
  current.onclose = null;
  try { current.close(); } catch { /* already gone */ }
}

function scheduleReconnect(reason: string): void {
  if (reloading || retryTimer) return;
  retryAttempt += 1;
  const wait = alertSocketRetryDelay(retryAttempt);
  reportSocket("reconnect", { reason: reason });
  retryTimer = setTimeout(function () {
    retryTimer = 0;
    connectWithClips();
  }, wait) as unknown as number;
}

function hardReload(): void {
  // location.reload() often serves OBS's cached page and then stops reconnecting.
  // A new query misses that cache. If the page is still here, keep the socket alive.
  reloadArmed = true;
  let next = "";
  try {
    const url = new URL(location.href);
    url.searchParams.set("sc-reload", String(Date.now()));
    next = url.toString();
  } catch {
    next = "";
  }
  setTimeout(function () {
    reloadArmed = false;
    reloading = false;
    if (!socket || socket.readyState !== 1) scheduleReconnect("reload-stayed");
  }, 2500);
  if (next) location.replace(next);
  else location.reload();
}

window.addEventListener("pagehide", function () {
  if (reloadArmed) reloading = true;
});

function postAuthFailed(): void {
  try {
    if (window.parent !== window) window.parent.postMessage({ type: "sc-auth-failed" }, window.location.origin);
  } catch {}
}

/** A framed chat iframe could not renew its own doc ticket: reload the top page. */
window.addEventListener("message", function (event) {
  var data = event.data;
  if (!data || data.type !== "sc-auth-failed") return;
  // Only this app's own framed sub-documents may trigger a reload (#805). A
  // widget or other same-window page posting the message from any other origin
  // is ignored, before either the framed bubble-up or the top-level reload.
  if (!authFailedMessageTrusted(event.origin, window.location.origin)) return;
  if (window.parent !== window) {
    postAuthFailed();
    return;
  }
  if (Date.now() - lastReloadAt < 10000) return;
  lastReloadAt = Date.now();
  hardReload();
});

async function refuseSocket(): Promise<void> {
  let status: number | null = null;
  try {
    const probe = await fetch(socketStatusProbePath(scTokenSocketPath, "alerts", scTickets), { cache: "no-store" });
    status = probe.status;
  } catch {
    status = null;
  }
  const plan = socketFailureAction({ framed: window.parent !== window, status, now: Date.now(), lastReloadAt });
  if (plan.action === "reload") {
    lastReloadAt = plan.reloadAt ?? Date.now();
    hardReload();
    return;
  }
  if (plan.action === "bubble") {
    postAuthFailed();
    return;
  }
  scheduleReconnect("refused");
}


function connectWithClips(): void {
  if (reloading) return;
  if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return;
  generation += 1;
  const mine = generation;
  let next: WebSocket;
  let opened = false;
  try {
    next = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + withSocketTicket(scTokenSocketPath, "alerts", scTickets));
  } catch {
    scheduleReconnect("error");
    return;
  }
  socket = next;
  phase = "connecting";
  openedAt = Date.now();
  lastRx = openedAt;
  next.onopen = function () {
    if (mine !== generation) return;
    opened = true;
    phase = "open";
    retryAttempt = 0;
    lastRx = Date.now();
    lastPing = lastRx;
    reportSocket("open", {});
  };
  next.onmessage = function (event) {
    if (mine !== generation || reloading) return;
    let message: AlertMessage;
    try { message = JSON.parse(event.data) as AlertMessage; } catch { return; }
    lastRx = Date.now();
    if (applyTicketRefresh(scTickets, message)) return;
    if (message.type === "alert-pong") return;
    if (shoutout.handle(message)) return;
    if (message.type === "hello") {
      if (message.overlayHash && message.overlayHash !== OVERLAY_HASH) {
        hardReload();
        return;
      }
      next.send(JSON.stringify({ type: "overlay-hello", version: OVERLAY_VERSION, overlayHash: OVERLAY_HASH }));
      return;
    }
    if (message.type === "alert-caption") {
      alertFontId = typeof message.fontId === "string" ? message.fontId : "";
      alertSmoothing = message.smoothing !== false;
      paintAlertCaption();
    }
    if (message.type === "overlay-audio") {
      var nextMaster = Number(message.alerts);
      alertMaster = Number.isFinite(nextMaster) ? Math.max(0, Math.min(1, nextMaster)) : 1;
      applyAlertMaster();
      if (typeof message.shoutouts === "number") shoutout.setVolume(message.shoutouts);
    }
    if (message.type === "alert-stop") hide();
    if (message.type === "alert-play" && message.job) play(message.job);
    if (message.type === "action-sound") playActionSound(message);
    if (message.type === "overlay-alert") playOverlayAlert(message as AlertJob);
    if (message.type === "stream-alert") showStreamAlert(message as AlertJob);
    if (message.type === "overlay-alert-skip" && actionBusy) nextAction();
    if (message.type === "overlay-alert-clear") {
      actionQueue = [];
      actionToken += 1;
      clearActionClip();
      actionBusy = false;
      window.__scActionBusy = false;
    }
    if (message.type === "sound-timer-stop") stopTimerAudio(message.timerId);
    if (message.type === "sound-timer-play") playTimerAudio(message);
  };
  next.onerror = function () {
    if (mine !== generation) return;
    reportSocket("error", { reason: "error" });
    // Some OBS builds fire error and never close. Drop the socket if it is still not open.
    setTimeout(function () {
      if (mine !== generation || phase !== "connecting") return;
      if (next.readyState === WebSocket.OPEN) return;
      retireSocket();
      void refuseSocket();
    }, 400);
  };
  next.onclose = function (event) {
    if (mine !== generation) return;
    const wasConnecting = phase === "connecting";
    phase = "idle";
    if (socket === next) socket = null;
    reportSocket("close", { code: typeof event.code === "number" ? event.code : 0, reason: "closed" });
    if (wasConnecting && !opened) {
      void refuseSocket();
      return;
    }
    scheduleReconnect("closed");
  };
}

setInterval(function () {
  if (reloading || !socket) return;
  const now = Date.now();
  const reason = alertSocketShouldDrop({
    phase: phase,
    ageMs: phase === "connecting" ? now - openedAt : 0,
    silentMs: phase === "open" ? now - lastRx : 0,
  });
  if (reason) {
    reportSocket("close", { reason: reason });
    retireSocket();
    scheduleReconnect(reason);
    return;
  }
  if (phase !== "open" || socket.readyState !== WebSocket.OPEN) return;
  if (now - lastRx < ALERT_SOCKET_PING_MS || now - lastPing < ALERT_SOCKET_PING_MS) return;
  lastPing = now;
  try {
    socket.send(JSON.stringify({ type: "alert-ping" }));
  } catch {
    reportSocket("error", { reason: "error" });
    retireSocket();
    scheduleReconnect("error");
  }
}, 1000);

connectWithClips();
})();
