import { ACTION_KIND_LABELS } from "../../shared/actions-form";
import { DEFAULT_FONT } from "../../shared/chat-overlay";
import { fontClientPrelude } from "../../shared/font-file";
import { overlayAsset } from "../../shared/overlay-address";
import type { LayoutMessage, ResolvedLayout, ResolvedWidget } from "../../shared/overlay-layout";
import { widgetBridgeJs } from "../widget-bridge";

export type OverlayLayer = "both" | "chat" | "alerts" | "tts";

/**
 * One browser source for chat, alerts, and speech.
 * Alert audio and TTS audio stay in the top document, which is what OBS controls.
 * Chat is the same page as /overlay/chat, framed behind the alerts.
 * layer=chat and layer=alerts return those pages unchanged.
 * layer=tts is an optional extra page. The default combined page already includes speech.
 */
export function buildCombinedOverlay(input: {
  alertsHtml: string;
  chatHtml: string;
  layer: OverlayLayer;
  preset: string;
  /** Empty on the desktop, so the iframe address stays /overlay/chat. */
  prefix?: string;
}): string {
  const prefix = input.prefix ?? "";
  if (input.layer === "tts") return buildTtsOverlayPage(prefix);
  if (input.layer === "chat" || !input.alertsHtml) return input.chatHtml;
  if (input.layer === "alerts") return input.alertsHtml;
  const query = input.preset ? `?preset=${encodeURIComponent(input.preset)}` : "";
  const frame =
    `<iframe title="Chat" src="${overlayAsset(prefix, "/overlay/chat")}${query}" allow="autoplay" ` +
    `style="position:absolute;left:0;top:0;width:1920px;height:1080px;border:0;background:transparent;pointer-events:none"></iframe>`;
  const withChat = input.alertsHtml.includes("<body>")
    ? input.alertsHtml.replace("<body>", `<body>${frame}`)
    : `${frame}${input.alertsHtml}`;
  return withChat.includes("</body>")
    ? withChat.replace("</body>", `${ttsLayerMarkup(prefix)}</body>`)
    : `${withChat}${ttsLayerMarkup(prefix)}`;
}

export function overlayLayer(value: string | null): OverlayLayer {
  const layer = (value ?? "").toLowerCase();
  if (layer === "chat" || layer === "alerts" || layer === "tts") return layer;
  return "both";
}

/**
 * The alerts document plus one chat frame and the speech frame.
 * Alert, speech, and Sound Timer audio stay in this document. The chat iframe
 * is only `/overlay/chat`, so nothing here opens a second alerts socket.
 * The layout script moves frames. It does not reload the page or start playback.
 */
export function buildLayoutShell(input: { alertsHtml: string; message: LayoutMessage; prefix?: string; editor?: boolean }): string {
  const prefix = input.prefix ?? "";
  const layout = input.message.layout;
  const alerts = layout.widgets.find((widget) => widget.type === "builtin.alerts");
  const hidden = !alerts || alerts.hidden;
  const style = layoutShellStyle(layout.width, layout.height, input.editor === true);
  let html = input.alertsHtml;
  html = html.includes("</head>") ? html.replace("</head>", `${style}</head>`) : `${style}${html}`;
  const body = hidden ? `<body class="alerts-hidden">` : `<body>`;
  html = html.includes("<body>") ? html.replace("<body>", body) : `${body}${html}`;
  const frames = layoutFrames(prefix, layout, input.editor === true);
  html = html.includes(body) ? html.replace(body, `${body}${frames}`) : `${frames}${html}`;
  const tail = `${ttsLayerMarkup(prefix)}<script>${layoutShellScript(overlayAsset(prefix, "/ws/layout"), input.message)}</script>`;
  return html.includes("</body>") ? html.replace("</body>", `${tail}</body>`) : `${html}${tail}`;
}

/** Client script for `/ws/layout`. It must not start audio or reload the page. */
export function layoutShellScript(socketPath: string, message: LayoutMessage): string {
  const initial = JSON.stringify(message).replace(/</g, "\\u003c");
  const root = socketPath.endsWith("/ws/layout") ? socketPath.slice(0, -"/ws/layout".length) : "";
  return `
window.__layoutSpeechFrame = true;
(function () {
  ${fontClientPrelude(DEFAULT_FONT, "sc-layout-faces")}
  var scFontList = ${JSON.stringify(`${root}/overlay/fonts`)};
  var scFontPrefix = ${JSON.stringify(`${root}/overlay/font/`)};
  var socketPath = ${JSON.stringify(socketPath)};
  var volume = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume");
  var requestedVolumes = typeof WeakMap === "function" ? new WeakMap() : null;
  var volumePatched = false;
  function muteOutputs() {
    var media = document.querySelectorAll("audio,video");
    if (!volumePatched && requestedVolumes) {
      for (var i = 0; i < media.length; i++) requestedVolumes.set(media[i], media[i].volume);
    }
    if (volume && volume.set && !volumePatched) {
      volumePatched = true;
      Object.defineProperty(HTMLMediaElement.prototype, "volume", {
        configurable: true,
        enumerable: volume.enumerable,
        get: volume.get,
        set: function (value) {
          if (requestedVolumes) requestedVolumes.set(this, value);
          volume.set.call(this, 0);
        }
      });
    }
    for (var j = 0; j < media.length; j++) {
      if (volume && volume.set) volume.set.call(media[j], 0);
      else media[j].volume = 0;
    }
  }
  function restoreOutputs() {
    if (!volumePatched || !volume || !volume.set) return;
    Object.defineProperty(HTMLMediaElement.prototype, "volume", volume);
    volumePatched = false;
    if (!requestedVolumes) return;
    var media = document.querySelectorAll("audio,video");
    for (var i = 0; i < media.length; i++) {
      if (requestedVolumes.has(media[i])) volume.set.call(media[i], requestedVolumes.get(media[i]));
    }
  }
  var editorPreview = false;
  var pinnedLayout = false;
  var audioOwner = false;
  try {
    var search = new URLSearchParams(location.search);
    editorPreview = search.get("editor") === "1";
    pinnedLayout = search.has("layout");
  } catch (err) {}
  function setAudioOwner(owner) {
    audioOwner = !!owner;
    if (editorPreview) return;
    if (owner) restoreOutputs();
    else muteOutputs();
  }
  if (editorPreview || pinnedLayout) muteOutputs();
  function widgetOf(layout, type) {
    var list = layout && layout.widgets ? layout.widgets : [];
    for (var i = 0; i < list.length; i++) if (list[i].type === type) return list[i];
    return null;
  }
  function place(el, widget, dragging) {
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
  function fillSpeech(card) {
    if (!card) return;
    card.style.position = "absolute";
    card.style.left = "0";
    card.style.top = "0";
    card.style.width = "100%";
    card.style.maxWidth = "100%";
    card.style.height = "100%";
    card.style.margin = "0";
    card.style.transform = "none";
  }
  var shownLayout = null;
  function shownWidget(widget) {
    return !!(widget && widget.transform && !widget.hidden);
  }
  function liveSpeech() {
    var card = document.getElementById("tts-card");
    return !!(card && card.style.display && card.style.display !== "none");
  }
  var kindLabels = ${JSON.stringify(ACTION_KIND_LABELS)};
  var recentEvents = [];
  var previewGoals = {};
  var previewAlertTimer = 0;
  var timerRows = {};
  var nowPlaying = { timerId: "", name: "" };
  var liveLabels = {};
  var streamOnlineAt = 0;
  var timerClock = null;
  var hostTypes = { "builtin.chat": 1, "builtin.alerts": 1, "builtin.speech": 1 };
  function mediaStart(el) {
    var start = el && el.play;
    if (typeof start !== "function") return;
    var result = start.call(el);
    if (result && result.catch) result.catch(function () {});
  }
  function mediaStop(el) {
    if (el && typeof el.pause === "function") el.pause();
  }
  function mediaSrc(id) {
    return typeof id === "string" && /^[a-f0-9]{16,64}$/.test(id) ? "/overlay/layout-media/" + id : "";
  }
  function formatClock(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var sec = total % 60;
    var ss = sec < 10 ? "0" + sec : String(sec);
    if (h > 0) return h + ":" + (m < 10 ? "0" + m : String(m)) + ":" + ss;
    return m + ":" + ss;
  }
  function clockText(widget) {
    var s = widget.settings || {};
    var mode = s.mode || "countdown";
    if (mode === "uptime") return formatClock(streamOnlineAt > 0 ? Date.now() - streamOnlineAt : 0);
    var row = timerRows[widget.id] || { elapsedMs: 0, running: false, at: 0 };
    var elapsed = row.elapsedMs + (row.running ? Math.max(0, Date.now() - row.at) : 0);
    if (mode === "countdown") return formatClock(Math.max(0, (Number(s.durationSec) || 0) * 1000 - elapsed));
    return formatClock(elapsed);
  }
  function timerLive(widget) {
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
      var el = document.getElementById("widget-" + widget.id);
      if (el) el.textContent = clockText(widget);
    }
    armTimerClock();
  }
  function eventLine(ev) {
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
  function liveLabel(widget, fallback) {
    if (liveLabels && Object.prototype.hasOwnProperty.call(liveLabels, widget.id)) return String(liveLabels[widget.id]);
    return fallback;
  }
  function fillText(el, text, size) {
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
  function fillWidget(el, widget, videoSlot) {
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
        el.style.outline = "";
        el.style.boxShadow = "";
      } else {
        img.removeAttribute("src");
        el.style.outline = editorPreview ? "2px dashed #14224c" : "";
        el.style.outlineOffset = "-2px";
        el.style.boxShadow = editorPreview ? "inset 0 0 0 1px rgba(255,255,255,0.95)" : "";
      }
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
          try { video.currentTime = 0; } catch (err) {}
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
    fillText(el, (widget.name || "Package") + "\\n" + (widget.placeholder ? "Package not installed." : "This package does not run."), 28);
    el.style.fontFamily = "sans-serif";
  }
  function paintBuiltins(layout) {
    var root = document.getElementById("layout-widgets");
    if (!root || !layout) return;
    var seen = {};
    var slot = 0;
    var list = layout.widgets || [];
    for (var i = 0; i < list.length; i++) {
      var widget = list[i];
      if (!widget || hostTypes[widget.type]) continue;
      if (widget.packageId) {
        try {
          if (paintPackage(widget)) seen[widget.id] = 1;
        } catch (err) {}
        continue;
      }
      seen[widget.id] = 1;
      var el = document.getElementById("widget-" + widget.id);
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
    armTimerClock();
  }
  function noteStream(ev) {
    if (!ev || !ev.kind) return;
    recentEvents.push(ev);
    if (recentEvents.length > 25) recentEvents = recentEvents.slice(recentEvents.length - 25);
    if (ev.kind === "stream.online") streamOnlineAt = ev.at > 0 ? ev.at : Date.now();
    if (ev.kind === "stream.offline") streamOnlineAt = 0;
  }
  function goalNumber(widget) {
    var s = widget.settings || {};
    if (editorPreview && previewGoals[widget.id] != null) return previewGoals[widget.id];
    return Number(s.current) || 0;
  }
  function previewGoalAdd(kind, ev) {
    if (kind === "custom") return 0;
    if (kind === "sub") return ev.kind === "sub" || ev.kind === "resub" || ev.kind === "gift" ? 1 : 0;
    if (ev.kind !== kind) return 0;
    if (ev.kind === "cheer" || ev.kind === "tip") {
      var display = ev.amount && ev.amount.display ? String(ev.amount.display) : "";
      var match = display.match(/-?\\d+(?:\\.\\d+)?/);
      if (!match) return 1;
      var value = Number(match[0]);
      if (!isFinite(value) || value < 0) return 1;
      return Math.max(0, Math.round(value));
    }
    return 1;
  }
  function bumpPreviewGoals(ev) {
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
  function showPreviewAlert(text) {
    if (!text || !shownLayout) return;
    var alerts = widgetOf(shownLayout, "builtin.alerts");
    if (!alerts || alerts.hidden) return;
    var el = document.getElementById("preview-alert");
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
    }, 6000);
  }
  function showPreviewSpeech(user, text) {
    if (window.__layoutSpeechHidden) return;
    var card = document.getElementById("tts-card");
    var name = document.getElementById("tts-card-name");
    var message = document.getElementById("tts-card-message");
    var badge = document.getElementById("tts-card-badge");
    if (name) name.textContent = user || "Preview";
    if (message) message.textContent = text || "";
    if (badge) badge.textContent = "Test";
    if (!card) return;
    card.style.display = "block";
    card.style.opacity = "1";
  }
  function applyLayout(payload) {
    if (!payload || payload.type !== "layout" || !payload.layout) return;
    var layout = payload.layout;
    var previous = shownLayout;
    var ms = 0;
    if (payload.transition === "fade" && previous && previous.id !== layout.id) {
      ms = Number(payload.fadeMs) || 0;
      if (ms < 50 || ms > 500) ms = 0;
    }
    function placeOrFade(el, widget, before, skip) {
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
    var chatFrame = document.getElementById("chat-frame");
    placeOrFade(chatFrame, chat, widgetOf(previous, "builtin.chat"), false);
    placeOrFade(document.getElementById("alerts-outline"), alerts, widgetOf(previous, "builtin.alerts"), true);
    if (chatFrame) {
      var next = chat && !chat.hidden ? (chatFrame.getAttribute("data-src") || "") : "";
      if ((chatFrame.getAttribute("src") || "") !== next) {
        if (next) chatFrame.setAttribute("src", next);
        else chatFrame.removeAttribute("src");
      }
    }
    document.body.classList.toggle("alerts-hidden", !alerts || !!alerts.hidden);
    document.body.style.setProperty("--alerts-z", alerts ? String(alerts.z) : "0");
    var speechFrame = document.getElementById("speech-frame");
    placeOrFade(speechFrame, speech, widgetOf(previous, "builtin.speech"), liveSpeech());
    window.__layoutSpeechHidden = !speech || !!speech.hidden;
    var card = document.getElementById("tts-card");
    if (speechFrame && card && card.parentNode !== speechFrame) speechFrame.appendChild(card);
    if (window.__layoutSpeechHidden) {
      if (card) card.style.display = "none";
    } else {
      fillSpeech(card);
    }
    shownLayout = layout;
    paintBuiltins(layout);
  }
  ${widgetBridgeJs}
  applyLayout(${initial});
  var editorQuery = "";
  var layoutQuery = "";
  try {
    var params = new URLSearchParams(location.search);
    if (params.get("editor") === "1") editorQuery = "?editor=1";
    var pin = params.get("layout");
    if (pin) layoutQuery = (editorQuery ? "&" : "?") + "layout=" + encodeURIComponent(pin);
  } catch (err) {}
  scLoadFaces(scFontList, scFontPrefix, function () { paintBuiltins(shownLayout); });
  var socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + socketPath + editorQuery + layoutQuery);
  socket.onopen = function () {
    try { flushWidgetQueue(); } catch (err) {}
  };
  socket.onmessage = function (event) {
    var payload;
    try { payload = JSON.parse(event.data); } catch (err) { return; }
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
      try { playWidgetSound(payload); } catch (err) {}
      return;
    }
    if (payload && payload.type === "widget-down") {
      try { deliverWidget(payload); } catch (err) {}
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
  };
})();
`;
}

function layoutShellStyle(width: number, height: number, editor: boolean): string {
  const w = Math.round(width);
  const h = Math.round(height);
  const editorCss = editor
    ? `
    html { color-scheme: normal; background-color: transparent; }
    body {
      background-color: #c5cad3;
      background-image:
        linear-gradient(45deg, #e7ebf1 25%, transparent 25%),
        linear-gradient(-45deg, #e7ebf1 25%, transparent 25%),
        linear-gradient(45deg, transparent 75%, #e7ebf1 75%),
        linear-gradient(-45deg, transparent 75%, #e7ebf1 75%);
      background-size: 48px 48px;
      background-position: 0 0, 0 24px, 24px -24px, -24px 0;
    }
    #chat-frame, #speech-frame, #alerts-outline, #layout-widgets > * {
      outline: 2px dashed #14224c;
      outline-offset: -2px;
      box-shadow: inset 0 0 0 1px rgba(255,255,255,0.95);
    }`
    : "";
  return `<style id="layout-shell">
    html, body { width: ${w}px; height: ${h}px; pointer-events: none; }
    body > video:not(#tts-clip), body > img, body > .action-caption { z-index: var(--alerts-z, 2); }
    body.alerts-hidden > video:not(#tts-clip), body.alerts-hidden > img, body.alerts-hidden > .action-caption { visibility: hidden; }
    #chat-frame, #speech-frame, #layout-widgets { pointer-events: none; overflow: hidden; background: transparent; border: 0; }
    #layout-widgets { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
    #tts-clip { z-index: 4; }
    @keyframes layout-fade { from { opacity: 0 } to { opacity: 1 } }
    ${editorCss}
  </style>`;
}

function layoutFrames(prefix: string, layout: ResolvedLayout, editor = false): string {
  const chat = layout.widgets.find((widget) => widget.type === "builtin.chat");
  const speech = layout.widgets.find((widget) => widget.type === "builtin.speech");
  const preset = chat && typeof chat.settings.presetId === "string" ? chat.settings.presetId : "default";
  const src = `${overlayAsset(prefix, "/overlay/chat")}?fit=widget&preset=${encodeURIComponent(preset)}${editor ? "&editor=1" : ""}`;
  const chatSrc = chat && !chat.hidden ? ` src="${src}"` : "";
  const alerts = layout.widgets.find((widget) => widget.type === "builtin.alerts");
  const alertsOutline = editor ? `<div id="alerts-outline" style="${frameStyle(alerts)}"></div>` : "";
  return `<iframe id="chat-frame" title="Chat" data-src="${src}"${chatSrc} allow="autoplay" style="${frameStyle(chat)}"></iframe><div id="speech-frame" style="${frameStyle(speech)}"></div>${alertsOutline}<div id="layout-widgets"></div>`;
}

function frameStyle(widget: ResolvedWidget | undefined): string {
  if (!widget) return "display:none;position:absolute;left:0;top:0;width:0;height:0;pointer-events:none";
  const t = widget.transform;
  return `display:${widget.hidden ? "none" : "block"};position:absolute;left:0;top:0;width:${t.width}px;height:${t.height}px;transform:translate3d(${t.x}px,${t.y}px,0) rotate(${t.rotation}deg);transform-origin:center center;opacity:${widget.opacity};z-index:${widget.z};border:0;background:transparent;pointer-events:none;overflow:hidden`;
}

/** Optional page. OBS does not need it when /overlay is already added. */
export function buildTtsOverlayPage(prefix = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Cache-Control" content="no-store" />
  <title>Speech</title>
</head>
<body style="margin:0;background:transparent">${ttsLayerMarkup(prefix)}</body>
</html>`;
}

function ttsLayerMarkup(prefix: string): string {
  const socketPath = overlayAsset(prefix, "/ws/tts");
  const fontPrefix = overlayAsset(prefix, "/overlay/font/");
  const fontList = overlayAsset(prefix, "/overlay/fonts");
  const cardPath = overlayAsset(prefix, "/overlay/tts-card");
  return `<div id="tts-card" style="display:none;position:absolute;left:50%;top:8%;transform:translateX(-50%);max-width:70%;color:#fff;font:600 42px var(--tts-font, ${DEFAULT_FONT});text-align:center;text-shadow:0 2px 6px #000"></div>
<video id="tts-clip" style="display:none;position:absolute;left:50%;top:16%;width:40%;height:40%;object-fit:contain;transform:translateX(-50%);background:transparent" playsinline></video>
<script>
  ${fontClientPrelude(DEFAULT_FONT, "sc-tts-faces")}
  scLoadFaces(${JSON.stringify(fontList)}, ${JSON.stringify(fontPrefix)});
  const ttsCard = document.getElementById("tts-card");
  const ttsAudio = document.createElement("audio");
  const ttsClip = document.getElementById("tts-clip");
  const ttsArt = document.createElement("img");
  const ttsText = document.createElement("div");
  const ttsHeader = document.createElement("div");
  const ttsBadge = document.createElement("span");
  const ttsName = document.createElement("span");
  const ttsMessage = document.createElement("div");
  const ttsTrack = document.createElement("div");
  const ttsFill = document.createElement("div");
  ttsArt.id = "tts-card-art";
  ttsArt.alt = "";
  ttsText.id = "tts-card-text";
  ttsBadge.id = "tts-card-badge";
  ttsName.id = "tts-card-name";
  ttsMessage.id = "tts-card-message";
  ttsTrack.id = "tts-card-progress";
  ttsFill.id = "tts-card-progress-fill";
  ttsHeader.append(ttsBadge, ttsName);
  ttsTrack.append(ttsFill);
  ttsText.append(ttsHeader, ttsMessage, ttsTrack);
  ttsBadge.style.color = "#111111";
  ttsBadge.style.fontWeight = "700";
  ttsBadge.style.fontSize = "12px";
  ttsBadge.style.lineHeight = "1.2";
  ttsBadge.style.padding = "2px 6px";
  ttsBadge.style.borderRadius = "4px";
  ttsBadge.style.flex = "0 0 auto";
  ttsName.style.overflow = "hidden";
  ttsName.style.textOverflow = "ellipsis";
  ttsName.style.whiteSpace = "nowrap";
  ttsName.style.minWidth = "0";
  ttsName.style.maxWidth = "100%";
  ttsMessage.style.whiteSpace = "pre-wrap";
  ttsMessage.style.overflowWrap = "anywhere";
  ttsTrack.style.width = "100%";
  ttsTrack.style.marginTop = "8px";
  ttsTrack.style.overflow = "hidden";
  ttsFill.style.height = "100%";
  ttsFill.style.width = "0%";
  document.body.append(ttsAudio);
  var ttsLegacyStyle = "display:none;position:absolute;left:50%;top:8%;transform:translateX(-50%);max-width:70%;color:#fff;font:600 42px var(--tts-font, ${DEFAULT_FONT});text-align:center;text-shadow:0 2px 6px #000";
  var ttsCustom = false;
  var ttsCardStyle = null;
  var ttsPlaying = false;
  var ttsToken = 0;
  var ttsLine = { user: "", text: "", platform: "" };
  var ttsMount = "";

  function ttsNum(value, fallback, min, max) {
    var numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.max(min, Math.min(max, numeric));
  }

  function ttsAlign(value) {
    return value === "left" || value === "right" ? value : "center";
  }

  function ttsColor(value, fallback) {
    return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : (fallback || "#ffffff");
  }

  function ttsShift(card) {
    return "translateX(" + (-ttsNum(card && card.x, 50, 0, 100)) + "%)";
  }

  function layoutOwnsSpeech() {
    return window.__layoutSpeechFrame === true;
  }

  function pinSpeechCard() {
    ttsCard.style.position = "absolute";
    ttsCard.style.left = "0";
    ttsCard.style.top = "0";
    ttsCard.style.width = "100%";
    ttsCard.style.maxWidth = "100%";
    ttsCard.style.height = "100%";
    ttsCard.style.margin = "0";
    ttsCard.style.transform = "none";
  }

  function ttsBadgeLabel(platform) {
    var key = String(platform || "").trim().toLowerCase();
    if (key === "twitch") return "TW";
    if (key === "youtube") return "YT";
    if (key === "kick") return "Kick";
    if (key === "test") return "TEST";
    return "";
  }

  function ttsBadgeColor(card, platform) {
    var key = String(platform || "").trim().toLowerCase();
    if (key === "twitch") return ttsColor(card.badgeTwitch, "#9146ff");
    if (key === "youtube") return ttsColor(card.badgeYoutube, "#ff0000");
    if (key === "kick") return ttsColor(card.badgeKick, "#53fc18");
    return ttsColor(card.badgeTest, "#7a7a80");
  }

  function ttsNameLayout(card) {
    return card && (card.nameLayout === "name-above" || card.nameLayout === "message") ? card.nameLayout : "name-message";
  }

  function mountTtsBody(card) {
    var mode = card.image ? "image" : "plate";
    var align = ttsAlign(card.align);
    if (ttsMount !== mode) {
      ttsCard.textContent = "";
      if (card.image) {
        ttsArt.style.display = "block";
        ttsArt.style.width = "100%";
        ttsArt.style.height = "auto";
        ttsCard.append(ttsArt);
      } else {
        ttsArt.removeAttribute("src");
      }
      ttsCard.append(ttsText);
      ttsMount = mode;
    }
    if (card.image) {
      ttsArt.src = "${cardPath}?v=" + encodeURIComponent(card.rev || "");
      var textX = ttsNum(card.textX, 50, 0, 100);
      var textY = ttsNum(card.textY, 50, 0, 100);
      ttsText.style.position = "absolute";
      ttsText.style.left = textX + "%";
      ttsText.style.top = textY + "%";
      ttsText.style.width = ttsNum(card.textWidth, 90, 10, 100) + "%";
      ttsText.style.transform = "translate(" + (-textX) + "%, " + (-textY) + "%)";
    } else {
      ttsText.style.position = "relative";
      ttsText.style.left = "0";
      ttsText.style.top = "0";
      ttsText.style.width = "100%";
      ttsText.style.transform = "none";
    }
    ttsText.style.textAlign = align;
    var layout = ttsNameLayout(card);
    ttsHeader.style.display = "flex";
    ttsHeader.style.alignItems = "center";
    ttsHeader.style.gap = "8px";
    ttsHeader.style.maxWidth = "100%";
    ttsHeader.style.width = "100%";
    ttsHeader.style.justifyContent = align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start";
    ttsHeader.style.flexWrap = layout === "name-message" ? "wrap" : "nowrap";
    if (layout === "name-message") {
      if (ttsMessage.parentNode !== ttsHeader) ttsHeader.append(ttsMessage);
      ttsMessage.style.flex = "1 1 12em";
      ttsMessage.style.marginTop = "0";
    } else if (ttsMessage.parentNode !== ttsText) {
      ttsText.append(ttsMessage);
      ttsText.append(ttsTrack);
      ttsMessage.style.flex = "none";
      ttsMessage.style.marginTop = "4px";
    }
    var bodySize = ttsNum(card.fontSize, 42, 12, 160);
    ttsName.style.flex = "0 1 auto";
    ttsName.style.fontSize = ttsNum(card.nameSize, bodySize, 12, 160) + "px";
    ttsName.style.color = ttsColor(card.nameColor, ttsColor(card.color));
    ttsMessage.style.fontSize = bodySize + "px";
    ttsMessage.style.color = ttsColor(card.color);
    ttsTrack.style.display = card.progress ? "block" : "none";
    ttsTrack.style.height = ttsNum(card.progressHeight, 6, 2, 24) + "px";
    ttsTrack.style.background = ttsColor(card.progressTrack, "#4a4a52");
    ttsFill.style.background = ttsColor(card.progressFill, "#e6e6e6");
  }

  function applyTtsCard(card) {
    var shown = ttsCard.style.display === "block";
    ttsCardStyle = card || null;
    if (!card || card.legacy) {
      ttsCustom = false;
      ttsMount = "";
      ttsCard.textContent = "";
      ttsArt.removeAttribute("src");
      ttsCard.setAttribute("style", ttsLegacyStyle);
      if (layoutOwnsSpeech()) pinSpeechCard();
      if (window.__layoutSpeechHidden || (card && card.show === false)) ttsCard.style.display = "none";
      else if (shown || ttsPlaying) ttsCard.style.display = "block";
      paintTtsLine(ttsLine.user, ttsLine.text, ttsLine.platform);
      return;
    }
    ttsCustom = true;
    var x = ttsNum(card.x, 50, 0, 100);
    var y = ttsNum(card.y, 8, 0, 90);
    ttsCard.style.position = "absolute";
    ttsCard.style.left = x + "%";
    ttsCard.style.top = y + "%";
    ttsCard.style.width = ttsNum(card.width, 70, 10, 100) + "%";
    ttsCard.style.maxWidth = card.image ? "none" : (ttsNum(card.plateMaxWidth, 560, 160, 1600) + "px");
    ttsCard.style.margin = "0";
    ttsCard.style.boxSizing = "border-box";
    ttsCard.style.fontFamily = "var(--tts-font, " + SC_DEFAULT_FONT + ")";
    ttsCard.style.fontWeight = "600";
    ttsCard.style.fontSize = Math.round(ttsNum(card.fontSize, 42, 12, 160)) + "px";
    scSmoothing(ttsCard, card.smoothing !== false);
    ttsCard.style.textAlign = ttsAlign(card.align);
    ttsCard.style.textShadow = "0 2px 6px #000";
    ttsCard.style.lineHeight = "1.25";
    if (card.plate) {
      ttsCard.style.background = ttsColor(card.plateFill, "#1c1c1f");
      ttsCard.style.border = ttsNum(card.plateBorderWidth, 2, 0, 24) + "px solid " + ttsColor(card.plateBorder, "#3a3a40");
      ttsCard.style.padding = ttsNum(card.platePadding, 16, 0, 80) + "px";
      ttsCard.style.borderRadius = "8px";
    } else {
      ttsCard.style.background = "transparent";
      ttsCard.style.border = "0";
      ttsCard.style.padding = "0";
      ttsCard.style.borderRadius = "0";
    }
    if (!ttsPlaying || ttsCard.style.opacity !== "0") ttsCard.style.transform = ttsShift(card);
    if (layoutOwnsSpeech()) pinSpeechCard();
    mountTtsBody(card);
    paintTtsLine(ttsLine.user, ttsLine.text, ttsLine.platform);
    if (window.__layoutSpeechHidden || card.show === false) ttsCard.style.display = "none";
    else if (shown || ttsPlaying) ttsCard.style.display = "block";
  }

  function paintTtsLine(user, text, platform) {
    ttsLine = { user: user || "", text: text || "", platform: platform || "" };
    if (!ttsCustom || !ttsCardStyle || ttsCardStyle.legacy) {
      if (!ttsCustom) ttsCard.textContent = ttsLine.user ? ttsLine.user + ": " + ttsLine.text : ttsLine.text;
      return;
    }
    var card = ttsCardStyle;
    var layout = ttsNameLayout(card);
    var label = ttsBadgeLabel(ttsLine.platform);
    var showBadge = !!card.badge && !!label;
    ttsBadge.textContent = label;
    ttsBadge.style.display = showBadge ? "inline-block" : "none";
    ttsBadge.style.background = ttsBadgeColor(card, ttsLine.platform);
    var name = layout === "message" ? "" : ttsLine.user;
    ttsName.textContent = name;
    ttsName.style.display = name ? "block" : "none";
    ttsMessage.textContent = layout === "name-message" && name ? (ttsLine.text ? ": " + ttsLine.text : "") : ttsLine.text;
    ttsHeader.style.display = showBadge || name || layout === "name-message" ? "flex" : "none";
  }

  function showTtsCard(card) {
    if (window.__layoutSpeechHidden || !card || card.show === false) {
      ttsCard.style.display = "none";
      return;
    }
    ttsCard.style.display = "block";
    if (layoutOwnsSpeech()) {
      ttsCard.style.opacity = "1";
      ttsCard.style.transform = "none";
      return;
    }
    var shift = ttsShift(card);
    if (card.motion && !card.legacy) {
      ttsCard.style.transition = "none";
      ttsCard.style.opacity = "0";
      ttsCard.style.transform = shift + " translateY(-10px)";
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          ttsCard.style.transition = "opacity 0.25s ease, transform 0.25s ease";
          ttsCard.style.opacity = "1";
          ttsCard.style.transform = shift + " translateY(0px)";
        });
      });
    } else {
      ttsCard.style.transition = "none";
      ttsCard.style.opacity = "1";
      ttsCard.style.transform = card.legacy ? "translateX(-50%)" : shift;
    }
  }

  function hideTtsCard(token, done) {
    var card = ttsCardStyle;
    var motion = !layoutOwnsSpeech() && !!(card && card.motion && card.show !== false && !card.legacy);
    var finish = function () {
      if (token !== ttsToken) return;
      ttsCard.style.display = "none";
      ttsFill.style.width = "0%";
      done();
    };
    if (!motion) {
      finish();
      return;
    }
    ttsCard.style.transition = "opacity 0.25s ease, transform 0.25s ease";
    ttsCard.style.opacity = "0";
    ttsCard.style.transform = ttsShift(card) + " translateY(-10px)";
    setTimeout(finish, 250);
  }

  ttsAudio.ontimeupdate = function () {
    var duration = ttsAudio.duration;
    if (!duration || !isFinite(duration)) return;
    var ratio = Math.max(0, Math.min(1, ttsAudio.currentTime / duration));
    ttsFill.style.width = (ratio * 100) + "%";
  };

  const ttsSocket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "${socketPath}");
  ttsSocket.onmessage = function (event) {
    let message;
    try { message = JSON.parse(event.data); } catch (err) { return; }
    if (message.type === "tts-font") {
      if (!scFontIdOk(message.id)) {
        document.documentElement.style.removeProperty("--tts-font");
        return;
      }
      scInstallFaces([{ id: message.id }].concat(scFontFaces), ${JSON.stringify(fontPrefix)});
      document.documentElement.style.setProperty("--tts-font", scFamily(message.id));
      return;
    }
    if (message.type === "tts-card") {
      applyTtsCard(message);
      return;
    }
    if (message.type === "tts-volume") {
      if (typeof message.volume === "number") ttsAudio.volume = Math.max(0, Math.min(1, message.volume));
      return;
    }
    if (message.type === "tts-show") {
      var token = ++ttsToken;
      if (message.card) applyTtsCard(message.card);
      paintTtsLine(message.user || "", message.text || "", message.platform || "");
      ttsFill.style.width = "0%";
      ttsPlaying = true;
      showTtsCard(ttsCardStyle);
      ttsAudio.volume = typeof message.volume === "number" ? Math.max(0, Math.min(1, message.volume)) : 1;
      ttsAudio.src = message.audio || "";
      var done = function () {
        if (token !== ttsToken) return;
        ttsPlaying = false;
        hideTtsCard(token, function () {
          if (ttsSocket.readyState === 1) ttsSocket.send(JSON.stringify({ type: "tts-done", id: message.id || "" }));
        });
      };
      ttsAudio.onended = done;
      ttsAudio.onerror = done;
      if (message.audio) ttsAudio.play().catch(done);
      else done();
      return;
    }
    if (message.type === "clip-show" && message.url) {
      ttsClip.src = message.url;
      ttsClip.style.display = "block";
      ttsClip.onended = function () { ttsClip.style.display = "none"; ttsClip.removeAttribute("src"); };
      ttsClip.play().catch(function () { ttsClip.style.display = "none"; });
    }
  };
</script>`;
}
