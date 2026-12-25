/**
 * Browser script for the layout shell on /overlay.
 * It moves frames. It does not start alert audio or reload the page.
 */
import { applyPollFallbackBox } from "../shared/poll-graph.ts";
import { applySpeechFrame } from "../shared/tts-card-style.ts";
import { createWidgetTicketHold, refreshDelayMs } from "../shared/widget-ticket-shell";
import { applyTicketRefresh, socketStatusProbePath, withSocketTicket } from "../shared/page-tickets.ts";
import { socketFailureAction } from "../shared/overlay-auth-recovery.ts";
import { scLoadFaces, scPaint } from "./fonts.ts";
import { paintPollCard, pollCardVisible, type PollCard } from "./poll-card.ts";

declare const scTokenFontList: string;
declare const scTokenFontPrefix: string;
declare const scTokenSocketPath: string;
declare const scTokenKindLabels: Record<string, string>;
declare const scTokenInitialLayout: LayoutPayload;
declare const scTokenEnforce: boolean;
declare const scTokenTickets: Record<string, string>;

declare global {
  interface Window {
    __layoutSpeechFrame?: boolean;
    __layoutSpeechHidden?: boolean;
    __layoutShoutoutHidden?: boolean;
  }
}

interface LayoutPayload {
  type?: string;
  layout?: LayoutBody;
  transition?: string;
  fadeMs?: number;
  dragging?: string;
  [key: string]: unknown;
}
interface LayoutBody {
  width: number;
  height: number;
  widgets?: LayoutWidget[];
  id?: string;
}
interface LayoutWidget {
  id: string;
  type?: string;
  hidden?: boolean;
  opacity?: number;
  z?: number;
  name?: string;
  placeholder?: boolean;
  packageId?: string;
  transform?: { x: number; y: number; width: number; height: number; rotation?: number };
  settings?: Record<string, unknown>;
}

window.__layoutSpeechFrame = true;
(function () {
  
    
  var scFontList = scTokenFontList;
  var scFontPrefix = scTokenFontPrefix;
  var socketPath = scTokenSocketPath;
  var scTickets: Record<string, string> = scTokenTickets;
  var lastReloadAt = 0;
  var volume = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume");
  var requestedVolumes = typeof WeakMap === "function" ? new WeakMap() : null;
  var volumePatched = false;
  function muteOutputs() {
    var media = document.querySelectorAll<HTMLMediaElement>("audio,video");
    if (!volumePatched && requestedVolumes) {
      for (var i = 0; i < media.length; i++) requestedVolumes.set(media[i], media[i].volume);
    }
    if (volume && volume.set && !volumePatched) {
      volumePatched = true;
      Object.defineProperty(HTMLMediaElement.prototype, "volume", {
        configurable: true,
        enumerable: volume.enumerable,
        // oxlint-disable-next-line typescript/unbound-method -- copied onto the prototype, not called here
        get: volume.get,
        set: function (value) {
          if (requestedVolumes) requestedVolumes.set(this, value);
          (volume!.set as (this: HTMLMediaElement, value: number) => void).call(this, 0);
        }
      });
    }
    for (var j = 0; j < media.length; j++) {
      if (volume && volume.set) (volume.set as (this: HTMLMediaElement, value: number) => void).call(media[j], 0);
      else media[j].volume = 0;
    }
  }
  function restoreOutputs() {
    if (!volumePatched || !volume || !volume.set) return;
    Object.defineProperty(HTMLMediaElement.prototype, "volume", volume);
    volumePatched = false;
    if (!requestedVolumes) return;
    var media = document.querySelectorAll<HTMLMediaElement>("audio,video");
    for (var i = 0; i < media.length; i++) {
      if (requestedVolumes.has(media[i])) (volume.set as (this: HTMLMediaElement, value: number) => void).call(media[i], requestedVolumes.get(media[i]));
    }
  }
  var editorPreview = false;
  var pinnedLayout = false;
  var audioOwner = false;
  try {
    var search = new URLSearchParams(location.search);
    editorPreview = search.get("editor") === "1";
    pinnedLayout = search.has("layout");
  } catch {}
  function setAudioOwner(owner: any) {
    audioOwner = !!owner;
    if (editorPreview) return;
    if (owner) restoreOutputs();
    else muteOutputs();
  }
  if (editorPreview || pinnedLayout) muteOutputs();
  function widgetOf(layout: any, type: any) {
    var list = layout && layout.widgets ? layout.widgets : [];
    for (var i = 0; i < list.length; i++) if (list[i].type === type) return list[i];
    return null;
  }
  function place(el: any, widget: any, dragging: any) {
    if (!el) return;
    if (!widget || !widget.transform) {
      el.style.display = "none";
      return;
    }
    var t = widget.transform;
    el.style.display = widget.hidden ? "none" : "block";
    el.style.position = "absolute";
    el.style.left = "0";
    el.style.top = "0";
    el.style.width = t.width + "px";
    el.style.height = t.height + "px";
    el.style.transform = "translate3d(" + t.x + "px," + t.y + "px,0) rotate(" + (t.rotation || 0) + "deg)";
    el.style.transformOrigin = "center center";
    el.style.opacity = String(widget.opacity);
    el.style.zIndex = String(widget.z);
    el.style.setProperty("will-change", dragging && dragging === widget.id ? "transform" : "auto");
  }
  function fillSpeech(card: any) {
    if (!card) return;
    applySpeechFrame(card);
  }
  var shownLayout: any = null;
  function shownWidget(widget: any) {
    return !!(widget && widget.transform && !widget.hidden);
  }
  function liveSpeech() {
    var card = document.getElementById("tts-card") as HTMLElement;
    return !!(card && card.style.display && card.style.display !== "none");
  }
  var kindLabels = scTokenKindLabels;
  var recentEvents: any = [];
  var previewGoals: Record<string, any> = {};
  var previewAlertTimer = 0;
  var timerRows: Record<string, any> = {};
  var nowPlaying = { timerId: "", name: "" };
  var liveLabels: Record<string, any> = {};
  var streamOnlineAt = 0;
  var timerClock: any = null;
  var pollCard: PollCard | null = null;
  var pollClock = 0;
  var hostTypes: Record<string, number> = { "builtin.chat": 1, "builtin.alerts": 1, "builtin.speech": 1, "builtin.shoutout": 1 };
  function mediaStart(el: any) {
    var start = el && el.play;
    if (typeof start !== "function") return;
    var result = start.call(el);
    if (result && result.catch) result.catch(function () {});
  }
  function mediaStop(el: any) {
    if (el && typeof el.pause === "function") el.pause();
  }
  function mediaSrc(id: any) {
    return typeof id === "string" && /^[a-f0-9]{16,64}$/.test(id) ? "/overlay/layout-media/" + id : "";
  }
  function formatClock(ms: any) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var sec = total % 60;
    var ss = sec < 10 ? "0" + sec : String(sec);
    if (h > 0) return h + ":" + (m < 10 ? "0" + m : String(m)) + ":" + ss;
    return m + ":" + ss;
  }
  function clockText(widget: any) {
    var s = widget.settings || {};
    var mode = s.mode || "countdown";
    if (mode === "uptime") return formatClock(streamOnlineAt > 0 ? Date.now() - streamOnlineAt : 0);
    var row = timerRows[widget.id] || { elapsedMs: 0, running: false, at: 0 };
    var elapsed = row.elapsedMs + (row.running ? Math.max(0, Date.now() - row.at) : 0);
    if (mode === "countdown") return formatClock(Math.max(0, (Number(s.durationSec) || 0) * 1000 - elapsed));
    return formatClock(elapsed);
  }
  function timerLive(widget: any) {
    if (!shownWidget(widget) || widget.type !== "builtin.timer") return false;
    var mode = widget.settings && widget.settings.mode;
    if (mode === "uptime") return streamOnlineAt > 0;
    var row = timerRows[widget.id];
    return !!(row && row.running);
  }
  function armTimerClock() {
    var list = shownLayout && shownLayout.widgets ? shownLayout.widgets : [];
    var live = false;
    for (var i = 0; i < list.length; i++) if (timerLive(list[i])) live = true;
    if (live && !timerClock) timerClock = setInterval(tickTimers, 1000);
    if (!live && timerClock) {
      clearInterval(timerClock);
      timerClock = null;
    }
  }
  function tickTimers() {
    var list = shownLayout && shownLayout.widgets ? shownLayout.widgets : [];
    for (var i = 0; i < list.length; i++) {
      var widget = list[i];
      if (!timerLive(widget)) continue;
      var el = document.getElementById("widget-" + widget.id) as HTMLElement;
      if (el) el.textContent = clockText(widget);
    }
    armTimerClock();
  }
  function eventLine(ev: any) {
    var parts = [kindLabels[ev.kind] || ev.kind || "", ev.actor && ev.actor.displayName ? ev.actor.displayName : ""];
    if (ev.count > 1) parts.push(String(ev.count));
    if (ev.title) parts.push(ev.title);
    if (ev.amount && ev.amount.display) parts.push(ev.amount.display);
    if (ev.text) parts.push(ev.text);
    var line = "";
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      line = line ? line + " " + parts[i] : String(parts[i]);
    }
    return line;
  }
  function liveLabel(widget: any, fallback: any) {
    if (liveLabels && Object.prototype.hasOwnProperty.call(liveLabels, widget.id)) return String(liveLabels[widget.id]);
    return fallback;
  }
  function fillText(el: any, text: any, size: any) {
    el.textContent = text;
    el.style.color = "#ffffff";
    el.style.fontSize = size + "px";
    el.style.lineHeight = "1.2";
    el.style.padding = "8px";
    el.style.boxSizing = "border-box";
    el.style.textShadow = "0 1px 2px rgba(0,0,0,0.85)";
    el.style.whiteSpace = "pre-wrap";
    el.style.overflow = "hidden";
  }
  function fillWidget(el: any, widget: any, videoSlot: any) {
    var s = widget.settings || {};
    if (widget.type === "builtin.label") {
      el.textContent = liveLabel(widget, typeof s.text === "string" ? s.text : "Label");
      el.style.color = typeof s.color === "string" ? s.color : "#ffffff";
      scPaint(el, s.fontId, s.size, s.smoothing !== false, 48);
      el.style.textAlign = s.align === "center" || s.align === "right" ? s.align : "left";
      el.style.lineHeight = "1.1";
      el.style.padding = "4px";
      el.style.whiteSpace = "pre-wrap";
      el.style.overflow = "hidden";
      el.style.textShadow = "0 1px 2px rgba(0,0,0,0.85)";
      return;
    }
    if (widget.type === "builtin.goal") {
      var rawLabel = typeof s.label === "string" ? s.label : "";
      var labelText = liveLabel(widget, rawLabel);
      var label = labelText ? labelText + " " : "";
      fillText(el, label + String(goalNumber(widget)) + " / " + String(s.target || 0), 42);
      scPaint(el, s.fontId, 42, s.smoothing !== false, 42);
      return;
    }
    if (widget.type === "builtin.timer") {
      fillText(el, clockText(widget), 56);
      scPaint(el, s.fontId, 56, s.smoothing !== false, 56);
      return;
    }
    if (widget.type === "builtin.now-playing") {
      var want = typeof s.timerId === "string" ? s.timerId : "";
      var name = nowPlaying.name && (!want || want === nowPlaying.timerId) ? nowPlaying.name : "";
      fillText(el, name, 36);
      scPaint(el, s.fontId, 36, s.smoothing !== false, 36);
      return;
    }
    if (widget.type === "builtin.poll") {
      el.setAttribute("data-poll-card", "1");
      paintPollCard(el, pollCard, Date.now());
      return;
    }
    if (widget.type === "builtin.event-list") {
      var kinds = s.kinds || [];
      var lines = [];
      for (var i = recentEvents.length - 1; i >= 0 && lines.length < 25; i--) {
        if (kinds.indexOf(recentEvents[i].kind) < 0) continue;
        lines.push(eventLine(recentEvents[i]));
      }
      el.textContent = "";
      el.style.color = "#ffffff";
      scPaint(el, s.fontId, 22, s.smoothing !== false, 22);
      el.style.lineHeight = "1.3";
      el.style.padding = "8px";
      el.style.overflow = "hidden";
      el.style.textShadow = "0 1px 2px rgba(0,0,0,0.85)";
      for (var n = 0; n < lines.length; n++) {
        var row = document.createElement("div");
        row.textContent = lines[n];
        el.appendChild(row);
      }
      return;
    }
    if (widget.type === "builtin.image") {
      var src = mediaSrc(s.mediaId);
      var img = el.querySelector("img");
      if (!img) {
        img = document.createElement("img");
        img.alt = "";
        img.style.width = "100%";
        img.style.height = "100%";
        el.appendChild(img);
      }
      img.style.objectFit = s.fit === "cover" ? "cover" : "contain";
      if (src) {
        if (img.getAttribute("src") !== src) img.setAttribute("src", src);
      } else {
        img.removeAttribute("src");
      }
      el.style.outline = "";
      el.style.boxShadow = "";
      return;
    }
    if (widget.type === "builtin.video") {
      var video = el.querySelector("video");
      if (!video) {
        video = document.createElement("video");
        video.setAttribute("playsinline", "");
        video.style.width = "100%";
        video.style.height = "100%";
        video.style.objectFit = "contain";
        el.appendChild(video);
      }
      var videoSrc = mediaSrc(s.mediaId);
      if ((video.getAttribute("src") || "") !== videoSrc) {
        if (videoSrc) video.setAttribute("src", videoSrc);
        else video.removeAttribute("src");
      }
      if (s.loop === false) video.removeAttribute("loop");
      else video.setAttribute("loop", "");
      var wantMute = s.muted !== false;
      video.muted = wantMute;
      video.volume = wantMute ? 0 : (typeof s.volume === "number" ? s.volume : 1);
      var allowed = shownWidget(widget) && !!videoSrc && videoSlot < 2;
      var playing = video.getAttribute("data-playing") === "1";
      if (!allowed) {
        if (playing || !video.paused) {
          mediaStop(video);
          try { video.currentTime = 0; } catch {}
        }
        video.removeAttribute("data-playing");
        video.removeAttribute("autoplay");
        return;
      }
      if (!playing) {
        video.setAttribute("autoplay", "");
        video.setAttribute("data-playing", "1");
        mediaStart(video);
      }
      return;
    }
    fillText(el, (widget.name || "Package") + "\n" + (widget.placeholder ? "Package not installed." : "This package does not run."), 28);
    el.style.fontFamily = "sans-serif";
  }
  function paintBuiltins(layout: any) {
    var root = document.getElementById("layout-widgets") as HTMLElement;
    if (!root || !layout) return;
    var seen: Record<string, number> = {};
    var slot = 0;
    var list = layout.widgets || [];
    for (var i = 0; i < list.length; i++) {
      var widget = list[i];
      if (!widget || hostTypes[widget.type]) continue;
      if (widget.packageId) {
        try {
          if (paintPackage(widget)) seen[widget.id] = 1;
        } catch {}
        continue;
      }
      seen[widget.id] = 1;
      var el = document.getElementById("widget-" + widget.id) as HTMLElement;
      if (!el) {
        el = document.createElement("div");
        el.id = "widget-" + widget.id;
        el.style.overflow = "hidden";
        root.appendChild(el);
      }
      place(el, widget, null);
      var videoSlot = slot;
      if (widget.type === "builtin.video" && shownWidget(widget) && widget.settings && mediaSrc(widget.settings.mediaId)) slot += 1;
      fillWidget(el, widget, videoSlot);
    }
    var kids = root.children;
    for (var j = kids.length - 1; j >= 0; j--) {
      var child = kids[j];
      var id = child.id.slice(7);
      if (seen[id]) continue;
      forgetWidget(id);
      mediaStop(child.querySelector("video"));
      root.removeChild(child);
    }
    syncPoll();
    armTimerClock();
  }
  function syncPoll() {
    var now = Date.now();
    var nodes = document.querySelectorAll("[data-poll-card]");
    for (var i = 0; i < nodes.length; i++) paintPollCard(nodes[i] as HTMLElement, pollCard, now);
    var hasWidget = false;
    var list = shownLayout && shownLayout.widgets ? shownLayout.widgets : [];
    for (var w = 0; w < list.length; w++) {
      if (list[w] && list[w].type === "builtin.poll") hasWidget = true;
    }
    var fallback = document.getElementById("poll-fallback") as HTMLElement | null;
    if (!fallback && document.body) {
      fallback = document.createElement("div");
      fallback.id = "poll-fallback";
      applyPollFallbackBox(fallback);
      fallback.style.display = "none";
      document.body.appendChild(fallback);
    }
    var show = !!fallback && !hasWidget && pollCardVisible(pollCard, now);
    if (fallback) {
      fallback.style.display = show ? "block" : "none";
      if (show) paintPollCard(fallback, pollCard, now);
      else fallback.textContent = "";
    }
    var live = pollCardVisible(pollCard, now);
    if (live && !pollClock) pollClock = setInterval(syncPoll, 250) as unknown as number;
    if (!live && pollClock) {
      clearInterval(pollClock);
      pollClock = 0;
    }
  }
  function noteStream(ev: any) {
    if (!ev || !ev.kind) return;
    recentEvents.push(ev);
    if (recentEvents.length > 25) recentEvents = recentEvents.slice(recentEvents.length - 25);
    if (ev.kind === "stream.online") streamOnlineAt = ev.at > 0 ? ev.at : Date.now();
    if (ev.kind === "stream.offline") streamOnlineAt = 0;
  }
  function goalNumber(widget: any) {
    var s = widget.settings || {};
    if (editorPreview && previewGoals[widget.id] != null) return previewGoals[widget.id];
    return Number(s.current) || 0;
  }
  function previewGoalAdd(kind: any, ev: any) {
    if (kind === "custom") return 0;
    if (kind === "sub") return ev.kind === "sub" || ev.kind === "resub" || ev.kind === "gift" ? 1 : 0;
    if (ev.kind !== kind) return 0;
    if (ev.kind === "cheer" || ev.kind === "tip") {
      var display = ev.amount && ev.amount.display ? String(ev.amount.display) : "";
      var match = display.match(/-?\d+(?:\.\d+)?/);
      if (!match) return 1;
      var value = Number(match[0]);
      if (!isFinite(value) || value < 0) return 1;
      return Math.max(0, Math.round(value));
    }
    return 1;
  }
  function bumpPreviewGoals(ev: any) {
    if (!editorPreview || !ev || ev.test !== true || !shownLayout) return;
    var widgets = shownLayout.widgets || [];
    for (var i = 0; i < widgets.length; i++) {
      var widget = widgets[i];
      if (!widget || widget.type !== "builtin.goal" || !widget.settings) continue;
      var add = previewGoalAdd(widget.settings.kind || "follow", ev);
      if (!add) continue;
      var base = previewGoals[widget.id] != null ? previewGoals[widget.id] : (Number(widget.settings.current) || 0);
      var next = Math.round(base + add);
      if (next < 0) next = 0;
      if (next > 1000000000) next = 1000000000;
      previewGoals[widget.id] = next;
    }
  }
  function showPreviewAlert(text: any) {
    if (!text || !shownLayout) return;
    var alerts = widgetOf(shownLayout, "builtin.alerts");
    if (!alerts || alerts.hidden) return;
    var el = document.getElementById("preview-alert") as HTMLElement;
    if (!el) {
      el = document.createElement("div");
      el.id = "preview-alert";
      el.style.position = "absolute";
      el.style.left = "50%";
      el.style.top = "12%";
      el.style.transform = "translateX(-50%)";
      el.style.maxWidth = "70%";
      el.style.color = "#fff";
      el.style.font = "600 42px sans-serif";
      el.style.textAlign = "center";
      el.style.textShadow = "0 2px 6px #000";
      el.style.zIndex = "5";
      el.style.pointerEvents = "none";
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.display = "block";
    if (previewAlertTimer) clearTimeout(previewAlertTimer);
    previewAlertTimer = setTimeout(function () {
      el.style.display = "none";
      el.textContent = "";
    }, 6000) as unknown as number;
  }
  function showPreviewSpeech(user: any, text: any) {
    if (window.__layoutSpeechHidden) return;
    var card = document.getElementById("tts-card") as HTMLElement;
    var name = document.getElementById("tts-card-name") as HTMLElement;
    var message = document.getElementById("tts-card-message") as HTMLElement;
    var badge = document.getElementById("tts-card-badge") as HTMLElement;
    if (name) name.textContent = user || "Preview";
    if (message) message.textContent = text || "";
    if (badge) badge.textContent = "Test";
    if (!card) return;
    card.style.display = "block";
    card.style.opacity = "1";
  }
  function applyLayout(payload: any) {
    if (!payload || payload.type !== "layout" || !payload.layout) return;
    var layout = payload.layout;
    var previous = shownLayout;
    var ms = 0;
    if (payload.transition === "fade" && previous && previous.id !== layout.id) {
      ms = Number(payload.fadeMs) || 0;
      if (ms < 50 || ms > 500) ms = 0;
    }
    function placeOrFade(el: any, widget: any, before: any, skip: any) {
      var was = shownWidget(before);
      var now = shownWidget(widget);
      if (el && ms && was && !now && !skip) {
        el.style.animation = "layout-fade " + ms + "ms linear reverse";
        setTimeout(function () {
          place(el, widget, payload.dragging);
          el.style.animation = "";
        }, ms);
        return;
      }
      place(el, widget, payload.dragging);
      if (el && ms && !was && now && !skip) el.style.animation = "layout-fade " + ms + "ms linear";
      else if (el) el.style.animation = "";
    }
    document.documentElement.style.width = layout.width + "px";
    document.documentElement.style.height = layout.height + "px";
    document.body.style.width = layout.width + "px";
    document.body.style.height = layout.height + "px";
    var chat = widgetOf(layout, "builtin.chat");
    var alerts = widgetOf(layout, "builtin.alerts");
    var speech = widgetOf(layout, "builtin.speech");
    var chatFrame = document.getElementById("chat-frame") as HTMLElement;
    placeOrFade(chatFrame, chat, widgetOf(previous, "builtin.chat"), false);
    placeOrFade(document.getElementById("alerts-outline") as HTMLElement, alerts, widgetOf(previous, "builtin.alerts"), true);
    if (chatFrame) {
      var next = chat && !chat.hidden ? (chatFrame.getAttribute("data-src") || "") : "";
      if ((chatFrame.getAttribute("src") || "") !== next) {
        if (next) chatFrame.setAttribute("src", next);
        else chatFrame.removeAttribute("src");
      }
    }
    document.body.classList.toggle("alerts-hidden", !alerts || !!alerts.hidden);
    document.body.style.setProperty("--alerts-z", alerts ? String(alerts.z) : "0");
    var speechFrame = document.getElementById("speech-frame") as HTMLElement;
    placeOrFade(speechFrame, speech, widgetOf(previous, "builtin.speech"), liveSpeech());
    window.__layoutSpeechHidden = !speech || !!speech.hidden;
    var card = document.getElementById("tts-card") as HTMLElement;
    if (speechFrame && card && card.parentNode !== speechFrame) speechFrame.appendChild(card);
    if (window.__layoutSpeechHidden) {
      if (card) card.style.display = "none";
    } else {
      fillSpeech(card);
    }
    var shoutout = widgetOf(layout, "builtin.shoutout");
    var shoutFrame = document.getElementById("shoutout-frame") as HTMLElement;
    var shoutStage = document.getElementById("shoutout-stage") as HTMLElement;
    placeOrFade(shoutFrame, shoutout, widgetOf(previous, "builtin.shoutout"), false);
    window.__layoutShoutoutHidden = !!(shoutout && shoutout.hidden);
    if (shoutout && shoutFrame && shoutStage) {
      if (shoutStage.parentNode !== shoutFrame) shoutFrame.appendChild(shoutStage);
      shoutStage.style.position = "absolute";
      shoutStage.style.left = "0";
      shoutStage.style.top = "0";
      shoutStage.style.width = "100%";
      shoutStage.style.height = "100%";
      shoutStage.style.transform = "none";
      shoutStage.style.maxWidth = "none";
    } else if (shoutStage && shoutStage.parentNode !== document.body) {
      document.body.appendChild(shoutStage);
      if (typeof window.__scPlaceShoutoutStage === "function") window.__scPlaceShoutoutStage();
      else {
        shoutStage.style.position = "";
        shoutStage.style.left = "";
        shoutStage.style.top = "";
        shoutStage.style.width = "";
        shoutStage.style.height = "";
        shoutStage.style.transform = "";
        shoutStage.style.maxWidth = "";
      }
    }
    shownLayout = layout;
    paintBuiltins(layout);
  }
  
  var widgetFrames: Record<string, HTMLIFrameElement> = {};
  var widgetHidden: Record<string, boolean> = {};
  var widgetQueue: any = [];
  var previewSounds = false;
  var enforced = scTokenEnforce === true;
  var ticketHold = createWidgetTicketHold();
  var refreshTimers: Record<string, number> = {};
  function sendWidgetText(text: string) {
    if (!text || text.length > 65536) return;
    if (typeof socket === "undefined" || !socket || socket.readyState !== 1) {
      if (widgetQueue.length < 32) widgetQueue.push(text);
      return;
    }
    try { socket.send(text); } catch {}
  }
  function relayWidgetUp(id: string, message: any) {
    if (!enforced) {
      var plain = "";
      try { plain = JSON.stringify({ type: "widget-up", id: id, message: message }); } catch { return; }
      sendWidgetText(plain);
      return;
    }
    var stamped = ticketHold.stamp(id, message);
    if (stamped.kind !== "frame") return;
    sendWidgetText(stamped.text);
  }
  function armRefresh(entry: any) {
    if (!enforced || !entry || typeof entry.instanceId !== "string" || typeof entry.exp !== "number") return;
    var id = entry.instanceId;
    if (refreshTimers[id]) {
      clearTimeout(refreshTimers[id]);
      delete refreshTimers[id];
    }
    refreshTimers[id] = setTimeout(function () {
      delete refreshTimers[id];
      var held = ticketHold.current(id);
      if (!held) return;
      // Lapse recovery (design §6 bootstrap): if the held ticket is already
      // expired (machine slept past `exp`), send the synthetic ready unstamped so
      // the host's bootstrap re-mints — a held ticket that is merely near expiry
      // keeps the stamped refresh path.
      if (held.exp <= Date.now() / 1000) {
        var plain = "";
        try { plain = JSON.stringify({ type: "widget-up", id: id, message: { v: 1, type: "ready" }, refresh: true }); } catch { return; }
        sendWidgetText(plain);
        return;
      }
      var ready = ticketHold.stamp(id, { v: 1, type: "ready" }, true);
      if (ready.kind === "frame") sendWidgetText(ready.text);
    }, refreshDelayMs(entry.exp, Date.now())) as unknown as number;
  }
  function handleWidgetTickets(tickets: any) {
    var list = tickets || [];
    var flushed = ticketHold.hold(list);
    for (var i = 0; i < flushed.length; i++) {
      var messages = ticketHold.drain(flushed[i]);
      for (var m = 0; m < messages.length; m++) {
        var stamped = ticketHold.stamp(flushed[i], messages[m]);
        if (stamped.kind === "frame") sendWidgetText(stamped.text);
      }
    }
    for (var t = 0; t < list.length; t++) armRefresh(list[t]);
    for (var d = 0; d < list.length; d++) {
      var entry = list[d];
      if (entry && typeof entry.instanceId === "string") applyWidgetDocument(entry.instanceId);
    }
  }
  function flushWidgetQueue() {
    if (typeof socket === "undefined" || !socket || socket.readyState !== 1) return;
    var queued = widgetQueue;
    widgetQueue = [];
    for (var i = 0; i < queued.length; i++) {
      try { socket.send(queued[i]); } catch {}
    }
  }
  /** The package document URL: while enforcing it carries only the per-instance doc credential. */
  function widgetDocumentSrc(id: string): string {
    var base = "/overlay/widget/" + encodeURIComponent(id);
    if (!enforced) return base;
    var doc = ticketHold.document(id);
    return doc ? base + "?doc=" + encodeURIComponent(doc) : "about:blank";
  }
  function applyWidgetDocument(id: string) {
    if (!enforced) return;
    var frame = widgetFrames[id];
    if (!frame) return;
    var next = widgetDocumentSrc(id);
    if (next && frame.getAttribute("src") !== next) frame.setAttribute("src", next);
  }
  /** A new connection must never stamp a previous connection's tickets (SA-2 audit F4). */
  function clearWidgetTickets() {
    ticketHold.clear();
    for (var id in refreshTimers) {
      if (!Object.prototype.hasOwnProperty.call(refreshTimers, id)) continue;
      clearTimeout(refreshTimers[id]);
      delete refreshTimers[id];
    }
  }
  function paintPackage(widget: any) {
    var root = document.getElementById("layout-widgets") as HTMLElement;
    if (!root || !widget || !widget.id) return false;
    var hidden = !widget.transform || !!widget.hidden;
    var el = document.getElementById("widget-" + widget.id) as HTMLElement;
    if (hidden && !el) return false;
    if (!el) {
      el = document.createElement("div");
      el.id = "widget-" + widget.id;
      el.style.overflow = "hidden";
      root.appendChild(el);
    }
    place(el, widget, null);
    if (widget.placeholder) {
      var stale = el.querySelector("iframe");
      if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
      forgetWidget(widget.id);
      if (el.getAttribute("data-package") !== "missing") {
        el.setAttribute("data-package", "missing");
        el.textContent = "";
        fillText(el, (widget.name || "Package") + "\n" + "Package not installed.", 28);
        el.style.fontFamily = "sans-serif";
      }
      return true;
    }
    if (el.getAttribute("data-package") === "missing") {
      el.textContent = "";
      el.removeAttribute("data-package");
    }
    var frame = el.querySelector("iframe");
    if (!frame) {
      frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.setAttribute("src", widgetDocumentSrc(widget.id));
      frame.style.width = "100%";
      frame.style.height = "100%";
      frame.style.border = "0";
      frame.style.background = "transparent";
      frame.title = widget.name || "Package";
      el.appendChild(frame);
      widgetFrames[widget.id] = frame;
    }
    var wasHidden = widgetHidden[widget.id] === true;
    widgetHidden[widget.id] = hidden;
    if (frame.contentWindow && wasHidden !== hidden) {
      frame.contentWindow.postMessage({ v: 1, type: "visibility", hidden: hidden }, "*");
    }
    return true;
  }
  function forgetWidget(id: any) {
    delete widgetFrames[id];
    delete widgetHidden[id];
    ticketHold.forget(id);
    if (refreshTimers[id]) {
      clearTimeout(refreshTimers[id]);
      delete refreshTimers[id];
    }
  }
  function playWidgetSound(payload: any) {
    var allowed = editorPreview ? previewSounds : audioOwner;
    if (!allowed || !payload) return;
    var url = typeof payload.url === "string" ? payload.url : "";
    if (url.indexOf("/overlay/") !== 0) return;
    var el = document.getElementById("widget-sound") as HTMLAudioElement | null;
    if (!el) {
      el = document.createElement("audio");
      el.id = "widget-sound";
      el.setAttribute("playsinline", "");
      document.body.appendChild(el);
    }
    var level = typeof payload.volume === "number" && isFinite(payload.volume) ? payload.volume : 1;
    if (level < 0) level = 0;
    if (level > 1) level = 1;
    el.volume = level;
    if ((el.getAttribute("src") || "") !== url) el.setAttribute("src", url);
    mediaStart(el);
  }
  function deliverWidget(payload: any) {
    if (!payload || typeof payload.id !== "string") return;
    var frame = widgetFrames[payload.id];
    if (!frame || !frame.contentWindow) return;
    var files = payload.files || [];
    var fonts = payload.fonts || [];
    var jobs = [];
    var fontJobs: any = [];
    for (var i = 0; i < files.length; i++) jobs.push(fetchWidgetFile(files[i]));
    for (var f = 0; f < fonts.length; f++) {
      var font = fonts[f];
      if (!font || typeof font.url !== "string" || font.url.indexOf("/overlay/font/") !== 0) continue;
      fontJobs.push(fetchWidgetFile({ url: font.url, name: font.family, mime: font.mime }));
    }
    var message = payload.message;
    var target = frame;
    Promise.all(jobs).then(function (rows) {
      return Promise.all(fontJobs).then(function (fontRows) {
        var win = target.contentWindow;
        if (!win) return;
        var ready = [];
        var faces = [];
        for (var n = 0; n < rows.length; n++) if (rows[n]) ready.push(rows[n]);
        for (var m = 0; m < fontRows.length; m++) {
          if (!fontRows[m] || typeof fontRows[m].name !== "string") continue;
          faces.push({ family: fontRows[m].name, mime: fontRows[m].mime, bytes: fontRows[m].bytes });
        }
        try {
          if (faces.length) win.postMessage({ v: 1, type: "font-faces", faces: faces }, "*");
          if (ready.length) win.postMessage({ v: 1, type: "asset-bytes", files: ready }, "*");
          if (message) win.postMessage(message, "*");
        } catch {}
      });
    }).catch(function () {});
  }
  function fetchWidgetFile(file: any) {
    var url = file && typeof file.url === "string" ? file.url : "";
    var name = file && typeof file.name === "string" ? file.name : "";
    if (!name || url.indexOf("/overlay/") !== 0) return Promise.resolve(null);
    return fetch(url).then(function (res) {
      if (!res.ok) return null;
      var mime = res.headers.get("content-type") || (typeof file.mime === "string" ? file.mime : "");
      return res.arrayBuffer().then(function (bytes) {
        return { name: name, mime: mime, bytes: bytes };
      });
    }).catch(function () { return null; });
  }
  window.addEventListener("message", function (event) {
    var id = "";
    for (var key in widgetFrames) {
      if (!Object.prototype.hasOwnProperty.call(widgetFrames, key)) continue;
      if (widgetFrames[key] && widgetFrames[key].contentWindow === event.source) id = key;
    }
    if (!id) return;
    var message = event.data;
    if (!message || message.v !== 1 || typeof message.type !== "string") return;
    relayWidgetUp(id, message);
  });

  applyLayout(scTokenInitialLayout);
  var editorQuery = "";
  var layoutQuery = "";
  try {
    var params = new URLSearchParams(location.search);
    if (params.get("editor") === "1") editorQuery = "?editor=1";
    var pin = params.get("layout");
    if (pin) layoutQuery = (editorQuery ? "&" : "?") + "layout=" + encodeURIComponent(pin);
  } catch {}
  scLoadFaces(scFontList, scFontPrefix, function () { paintBuiltins(shownLayout); });
  var socket: WebSocket | null = null;
  var layoutAttempt = 0;
  var layoutRetryTimer = 0;
  function scheduleLayoutReconnect() {
    if (layoutRetryTimer) return;
    layoutAttempt += 1;
    var wait = Math.min(15_000, 500 * 2 ** (Math.max(1, Math.min(8, layoutAttempt)) - 1));
    layoutRetryTimer = setTimeout(function () {
      layoutRetryTimer = 0;
      connectLayout();
    }, wait) as unknown as number;
  }
  async function refuseLayoutSocket(): Promise<void> {
    var status: number | null = null;
    try {
      var pathname = new URL(socketPath, location.href).pathname;
      var probe = await fetch(socketStatusProbePath(pathname, "layout", scTickets), { cache: "no-store" });
      status = probe.status;
    } catch {
      status = null;
    }
    var framed = window.parent !== window;
    var plan = socketFailureAction({ framed: framed, status: status, now: Date.now(), lastReloadAt: lastReloadAt });
    if (plan.action === "reload") {
      lastReloadAt = plan.reloadAt ?? Date.now();
      location.reload();
      return;
    }
    if (plan.action === "bubble") {
      try { if (framed) window.parent.postMessage({ type: "sc-auth-failed" }, "*"); } catch {}
      return;
    }
    scheduleLayoutReconnect();
  }
  function handleLayoutMessage(event: MessageEvent) {
    var payload;
    try { payload = JSON.parse(event.data); } catch { return; }
    if (applyTicketRefresh(scTickets, payload)) return;
    if (payload && payload.type === "fonts") {
      scLoadFaces(scFontList, scFontPrefix, function () { paintBuiltins(shownLayout); });
      return;
    }
    if (payload && payload.type === "preview-audio") {
      previewSounds = payload.on === true;
      if (editorPreview) {
        if (previewSounds) restoreOutputs();
        else muteOutputs();
      }
      return;
    }
    if (payload && payload.type === "widget-play") {
      try { playWidgetSound(payload); } catch {}
      return;
    }
    if (payload && payload.type === "widget-down") {
      try { deliverWidget(payload); } catch {}
      return;
    }
    if (payload && payload.type === "widget-tickets") {
      try { handleWidgetTickets(payload.tickets); } catch {}
      return;
    }
    if (payload && payload.type === "audio-owner") {
      setAudioOwner(payload.owner === true);
      return;
    }
    if (payload && payload.type === "event-recent" && payload.events) {
      recentEvents = [];
      streamOnlineAt = 0;
      for (var i = 0; i < payload.events.length; i++) noteStream(payload.events[i]);
      paintBuiltins(shownLayout);
      return;
    }
    if (payload && payload.type === "stream-event" && payload.event) {
      noteStream(payload.event);
      if (payload.event.test === true) {
        bumpPreviewGoals(payload.event);
        showPreviewAlert(eventLine(payload.event));
      }
      paintBuiltins(shownLayout);
      return;
    }
    if (payload && payload.type === "preview-speech") {
      showPreviewSpeech(payload.user, payload.text);
      return;
    }
    if (payload && payload.type === "goals" && payload.rows && shownLayout) {
      var widgets = shownLayout.widgets || [];
      for (var g = 0; g < payload.rows.length; g++) {
        delete previewGoals[payload.rows[g].id];
        for (var w = 0; w < widgets.length; w++) {
          if (widgets[w].id === payload.rows[g].id && widgets[w].settings) widgets[w].settings.current = payload.rows[g].current;
        }
      }
      paintBuiltins(shownLayout);
      return;
    }
    if (payload && payload.type === "timers" && payload.rows) {
      timerRows = {};
      for (var t = 0; t < payload.rows.length; t++) timerRows[payload.rows[t].id] = payload.rows[t];
      paintBuiltins(shownLayout);
      return;
    }
    if (payload && payload.type === "live-text" && payload.labels && typeof payload.labels === "object") {
      liveLabels = payload.labels;
      paintBuiltins(shownLayout);
      return;
    }
    if (payload && payload.type === "poll") {
      pollCard = payload.poll && payload.poll.question ? payload.poll : null;
      if (shownLayout) paintBuiltins(shownLayout);
      else syncPoll();
      return;
    }
    if (payload && payload.type === "now-playing") {
      if (!payload.name) {
        if (!payload.timerId || nowPlaying.timerId === payload.timerId) nowPlaying = { timerId: "", name: "" };
      } else {
        nowPlaying = { timerId: String(payload.timerId || ""), name: String(payload.name) };
      }
      paintBuiltins(shownLayout);
      return;
    }
    applyLayout(payload);
  }
  function connectLayout() {
    if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return;
    // Tickets belong to a connection. Never carry a previous one into this one.
    clearWidgetTickets();
    var next = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + withSocketTicket(socketPath + editorQuery + layoutQuery, "layout", scTickets));
    socket = next;
    var opened = false;
    var failureHandled = false;
    function failed() {
      if (failureHandled) return;
      failureHandled = true;
      void refuseLayoutSocket();
    }
    next.onopen = function () {
      opened = true;
      layoutAttempt = 0;
      try { flushWidgetQueue(); } catch {}
    };
    next.onmessage = handleLayoutMessage;
    next.onerror = function () {
      // Some OBS builds fire error and never close. Drop the socket if it is still not open.
      setTimeout(function () {
        if (socket !== next || opened) return;
        if (next.readyState === WebSocket.OPEN) return;
        try { next.close(); } catch {}
        failed();
      }, 400);
    };
    next.onclose = function () {
      if (socket === next) socket = null;
      if (opened) scheduleLayoutReconnect();
      else failed();
    };
  }
  connectLayout();
})();
