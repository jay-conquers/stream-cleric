/**
 * Browser script for the speech card on /overlay and /overlay/tts.
 */
import { applySpeechFrame, ttsBoxShadow, ttsCardBoxSize, ttsFillBackground, ttsMotionTransition, ttsOutline, ttsTextShadow, TTS_WIDTH_FIT } from "../shared/tts-card-style.ts";
import { SC_DEFAULT_FONT, scFontFaces, scFontIdOk, scFamily, scInstallFaces, scLoadFaces, scSmoothing } from "./fonts.ts";
import {
  TTS_SOCKET_PING_MS,
  ttsSocketRetryDelay,
  ttsSocketShouldDrop,
  type TtsSocketPhase,
} from "./tts-socket.ts";
import { applyTicketRefresh, socketStatusProbePath, withSocketTicket } from "../shared/page-tickets.ts";
import { socketFailureAction } from "../shared/overlay-auth-recovery.ts";

declare const scTokenFontList: string;
declare const scTokenFontPrefix: string;
declare const scTokenCardQuery: string;
declare const scTokenSocketPath: string;
declare const scTokenTickets: Record<string, string>;

declare global {
  interface Window {
    __layoutSpeechFrame?: boolean;
    __layoutSpeechHidden?: boolean;
    __scClipBusy?: boolean;
    __scSpeechBusy?: boolean;
    __scStreamAlertBusy?: boolean;
    __scSpeechHeld?: any;
  }
}

(function () {
scLoadFaces(scTokenFontList, scTokenFontPrefix);
  var scTickets: Record<string, string> = scTokenTickets;
  let lastReloadAt = 0;
  const ttsCard = document.getElementById("tts-card") as HTMLElement;
  const ttsAudio = document.createElement("audio");
  const ttsClip = document.getElementById("tts-clip") as HTMLVideoElement;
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
  var ttsLegacyStyle = "display:none;position:absolute;left:50%;top:8%;transform:translateX(-50%);max-width:70%;color:#fff;font:600 42px var(--tts-font, " + SC_DEFAULT_FONT + ");text-align:center;text-shadow:0 2px 6px #000";
  var ttsCustom = false;
  var ttsCardStyle: any = null;
  var ttsPlaying = false;
  var ttsToken = 0;
  var ttsLine = { user: "", text: "", platform: "" };
  var ttsMount = "";

  function ttsNum(value: any, fallback: any, min: any, max: any) {
    var numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.max(min, Math.min(max, numeric));
  }

  function ttsAlign(value: any) {
    return value === "left" || value === "right" ? value : "center";
  }

  function ttsColor(value: any, fallback?: any) {
    return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : (fallback || "#ffffff");
  }

  function ttsShift(card: any) {
    return "translateX(" + (-ttsNum(card && card.x, 50, 0, 100)) + "%)";
  }

  function layoutOwnsSpeech() {
    return window.__layoutSpeechFrame === true;
  }

  function pinSpeechCard() {
    applySpeechFrame(ttsCard);
  }

  function ttsBadgeLabel(platform: any) {
    var key = String(platform || "").trim().toLowerCase();
    if (key === "twitch") return "TW";
    if (key === "youtube") return "YT";
    if (key === "kick") return "Kick";
    if (key === "test") return "TEST";
    return "";
  }

  function ttsBadgeColor(card: any, platform: any) {
    var key = String(platform || "").trim().toLowerCase();
    if (key === "twitch") return ttsColor(card.badgeTwitch, "#9146ff");
    if (key === "youtube") return ttsColor(card.badgeYoutube, "#ff0000");
    if (key === "kick") return ttsColor(card.badgeKick, "#53fc18");
    return ttsColor(card.badgeTest, "#7a7a80");
  }

  function ttsNameLayout(card: any) {
    return card && (card.nameLayout === "name-above" || card.nameLayout === "message") ? card.nameLayout : "name-message";
  }

  function ttsWidthMode(card: any) {
    return card && card.widthMode === "fit" ? "fit" : "fixed";
  }

  function ttsShadowStyle(card: any) {
    return card && (card.shadow === "hard" || card.shadow === "none") ? card.shadow : "soft";
  }

  function ttsMotionStyle(card: any) {
    return card && card.motionStyle === "stepped" ? "stepped" : "smooth";
  }

  function ttsFitsLine(card: any) {
    return !card.image && ttsWidthMode(card) === "fit";
  }

  function mountTtsBody(card: any) {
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
      ttsArt.src = scTokenCardQuery + encodeURIComponent(card.rev || "");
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
    var fit = ttsFitsLine(card);
    ttsText.style.width = card.image ? ttsText.style.width : (fit ? "auto" : "100%");
    ttsHeader.style.width = fit ? "auto" : "100%";
    if (layout === "name-message") ttsMessage.style.flex = fit ? "0 1 auto" : "1 1 12em";
    ttsName.style.flex = "0 1 auto";
    ttsName.style.maxWidth = fit ? "none" : "100%";
    ttsName.style.fontSize = ttsNum(card.nameSize, bodySize, 12, 160) + "px";
    ttsName.style.color = ttsColor(card.nameColor, ttsColor(card.color));
    ttsMessage.style.fontSize = bodySize + "px";
    ttsMessage.style.color = ttsColor(card.color);
    ttsMessage.style.lineHeight = String(ttsNum(card.lineHeight, 1.25, 1, 2));
    ttsTrack.style.display = card.progress ? "block" : "none";
    ttsTrack.style.height = ttsNum(card.progressHeight, 6, 2, 24) + "px";
    ttsTrack.style.background = ttsColor(card.progressTrack, "#4a4a52");
    ttsFill.style.background = ttsColor(card.progressFill, "#e6e6e6");
  }

  function applyTtsCard(card: any) {
    var shown = ttsCard.style.display === "block";
    ttsCardStyle = card || null;
    if (!card || card.legacy) {
      ttsCustom = false;
      ttsMount = "";
      ttsCard.textContent = "";
      ttsArt.removeAttribute("src");
      ttsCard.setAttribute("data-width-mode", "fixed");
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
    var box = ttsCardBoxSize({
      image: !!card.image,
      widthMode: ttsWidthMode(card),
      widthPercent: ttsNum(card.width, 70, 10, 100),
      maxWidthPx: ttsNum(card.plateMaxWidth, 560, 160, 1600),
    });
    ttsCard.style.left = x + "%";
    ttsCard.style.top = y + "%";
    ttsCard.style.width = box.width;
    ttsCard.style.maxWidth = box.maxWidth;
    ttsCard.setAttribute("data-width-mode", ttsFitsLine(card) ? TTS_WIDTH_FIT : "fixed");
    ttsCard.style.margin = "0";
    ttsCard.style.boxSizing = "border-box";
    ttsCard.style.fontFamily = "var(--tts-font, " + SC_DEFAULT_FONT + ")";
    ttsCard.style.fontWeight = "600";
    ttsCard.style.fontSize = Math.round(ttsNum(card.fontSize, 42, 12, 160)) + "px";
    scSmoothing(ttsCard, card.smoothing !== false);
    ttsCard.style.textAlign = ttsAlign(card.align);
    ttsCard.style.textShadow = ttsTextShadow(ttsShadowStyle(card));
    ttsCard.style.lineHeight = String(ttsNum(card.lineHeight, 1.25, 1, 2));
    ttsCard.style.borderRadius = ttsNum(card.plateRadius, 8, 0, 64) + "px";
    ttsCard.style.outline = ttsOutline(!!card.outline, ttsNum(card.outlineWidth, 2, 0, 24), ttsColor(card.outlineColor, "#000000"));
    ttsCard.style.outlineOffset = "0px";
    ttsCard.style.boxShadow = ttsBoxShadow({
      inset: !!card.inset,
      insetWidth: ttsNum(card.insetWidth, 2, 0, 24),
      insetColor: ttsColor(card.insetColor, "#ffffff"),
      shadow: ttsShadowStyle(card),
      shadowOffset: ttsNum(card.shadowOffset, 4, 0, 48),
      shadowColor: ttsColor(card.shadowColor, "#000000"),
    });
    if (card.plate) {
      ttsCard.style.background = ttsFillBackground(ttsColor(card.plateFill, "#1c1c1f"), ttsNum(card.plateOpacity, 1, 0, 1));
      ttsCard.style.border = ttsNum(card.plateBorderWidth, 2, 0, 24) + "px solid " + ttsColor(card.plateBorder, "#3a3a40");
      ttsCard.style.padding = ttsNum(card.platePadding, 16, 0, 80) + "px";
    } else {
      ttsCard.style.background = "transparent";
      ttsCard.style.border = "0";
      ttsCard.style.padding = "0";
    }
    if (!ttsPlaying || ttsCard.style.opacity !== "0") ttsCard.style.transform = ttsShift(card);
    if (layoutOwnsSpeech()) pinSpeechCard();
    mountTtsBody(card);
    paintTtsLine(ttsLine.user, ttsLine.text, ttsLine.platform);
    if (window.__layoutSpeechHidden || card.show === false) ttsCard.style.display = "none";
    else if (shown || ttsPlaying) ttsCard.style.display = "block";
  }

  function paintTtsLine(user: any, text: any, platform: any) {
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
    ttsBadge.style.color = ttsColor(card.badgeColor, "#111111");
    ttsBadge.style.fontSize = ttsNum(card.badgeSize, 12, 10, 28) + "px";
    var name = layout === "message" ? "" : ttsLine.user;
    ttsName.textContent = name;
    ttsName.style.display = name ? "block" : "none";
    ttsMessage.textContent = layout === "name-message" && name ? (ttsLine.text ? ": " + ttsLine.text : "") : ttsLine.text;
    ttsHeader.style.display = showBadge || name || layout === "name-message" ? "flex" : "none";
  }

  function showTtsCard(card: any) {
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
          ttsCard.style.transition = ttsMotionTransition(ttsMotionStyle(card));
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

  function hideTtsCard(token: any, done: any) {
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
    ttsCard.style.transition = ttsMotionTransition(ttsMotionStyle(card));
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

  function playSpeech(message: any): void {
    var token = ++ttsToken;
    if (message.card) applyTtsCard(message.card);
    paintTtsLine(message.user || "", message.text || "", message.platform || "");
    ttsFill.style.width = "0%";
    ttsPlaying = true;
    window.__scSpeechBusy = true;
    showTtsCard(ttsCardStyle);
    ttsAudio.volume = typeof message.volume === "number" ? Math.max(0, Math.min(1, message.volume)) : 1;
    ttsAudio.src = message.audio || "";
    var done = function () {
      if (token !== ttsToken) return;
      ttsPlaying = false;
      window.__scSpeechBusy = false;
      hideTtsCard(token, function () {
        if (ttsSocket && ttsSocket.readyState === 1) ttsSocket.send(JSON.stringify({ type: "tts-done", id: message.id || "" }));
      });
    };
    ttsAudio.onended = done;
    ttsAudio.onerror = done;
    if (message.audio) ttsAudio.play().catch(done);
    else done();
  }

  function handleTtsMessage(data: any) {
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (message.type === "tts-pong") return;
    if (message.type === "tts-font") {
      if (!scFontIdOk(message.id)) {
        document.documentElement.style.removeProperty("--tts-font");
        return;
      }
      scInstallFaces([{ id: message.id }].concat(scFontFaces), scTokenFontPrefix);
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
      if (window.__scClipBusy || (window.__scStreamAlertBusy && message.withAlert !== true)) {
        window.__scSpeechHeld = message;
        return;
      }
      playSpeech(message);
      return;
    }
    if (message.type === "clip-show" && message.url) {
      ttsClip.src = message.url;
      ttsClip.style.display = "block";
      ttsClip.onended = function () { ttsClip.style.display = "none"; ttsClip.removeAttribute("src"); };
      ttsClip.play().catch(function () { ttsClip.style.display = "none"; });
    }
  }

  let ttsSocket: WebSocket | null = null;
  let ttsGeneration = 0;
  let ttsPhase: TtsSocketPhase = "idle";
  let ttsRetryAttempt = 0;
  let ttsRetryTimer = 0;
  let ttsOpenedAt = 0;
  let ttsLastRx = 0;
  let ttsLastPing = 0;

  function retireTtsSocket(): void {
    ttsGeneration += 1;
    const current = ttsSocket;
    ttsSocket = null;
    ttsPhase = "idle";
    if (!current) return;
    current.onopen = null;
    current.onmessage = null;
    current.onerror = null;
    current.onclose = null;
    try { current.close(); } catch { /* already gone */ }
  }

  function scheduleTtsReconnect(): void {
    if (ttsRetryTimer) return;
    ttsRetryAttempt += 1;
    const wait = ttsSocketRetryDelay(ttsRetryAttempt);
    ttsRetryTimer = setTimeout(function () {
      ttsRetryTimer = 0;
      connectTts();
    }, wait) as unknown as number;
  }

  async function refuseTtsSocket(): Promise<void> {
    let status: number | null = null;
    try {
      const probe = await fetch(socketStatusProbePath(scTokenSocketPath, "tts", scTickets), { cache: "no-store" });
      status = probe.status;
    } catch {
      status = null;
    }
    const framed = window.parent !== window;
    const plan = socketFailureAction({ framed, status, now: Date.now(), lastReloadAt });
    if (plan.action === "reload") {
      lastReloadAt = plan.reloadAt ?? Date.now();
      location.reload();
      return;
    }
    if (plan.action === "bubble") {
      try { if (framed) window.parent.postMessage({ type: "sc-auth-failed" }, window.location.origin); } catch {}
      return;
    }
    scheduleTtsReconnect();
  }

  function connectTts(): void {
    if (ttsSocket && (ttsSocket.readyState === WebSocket.CONNECTING || ttsSocket.readyState === WebSocket.OPEN)) return;
    ttsGeneration += 1;
    const mine = ttsGeneration;
    let opened = false;
    let next: WebSocket;
    try {
      next = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + withSocketTicket(scTokenSocketPath, "tts", scTickets));
    } catch {
      scheduleTtsReconnect();
      return;
    }
    ttsSocket = next;
    ttsPhase = "connecting";
    ttsOpenedAt = Date.now();
    ttsLastRx = ttsOpenedAt;
    next.onopen = function () {
      if (mine !== ttsGeneration) return;
      opened = true;
      ttsPhase = "open";
      ttsRetryAttempt = 0;
      ttsLastRx = Date.now();
      ttsLastPing = ttsLastRx;
    };
    next.onmessage = function (event) {
      if (mine !== ttsGeneration) return;
      ttsLastRx = Date.now();
      let message: unknown;
      try { message = JSON.parse(String(event.data)); } catch { message = null; }
      if (applyTicketRefresh(scTickets, message)) return;
      handleTtsMessage(event.data);
    };
    next.onerror = function () {
      if (mine !== ttsGeneration) return;
      // Some OBS builds fire error and never close. Drop the socket if it is still not open.
      setTimeout(function () {
        if (mine !== ttsGeneration || ttsPhase !== "connecting") return;
        if (next.readyState === WebSocket.OPEN) return;
        retireTtsSocket();
        void refuseTtsSocket();
      }, 400);
    };
    next.onclose = function () {
      if (mine !== ttsGeneration) return;
      const wasConnecting = ttsPhase === "connecting";
      ttsPhase = "idle";
      if (ttsSocket === next) ttsSocket = null;
      if (wasConnecting && !opened) {
        void refuseTtsSocket();
        return;
      }
      scheduleTtsReconnect();
    };
  }

  setInterval(function () {
    if (!window.__scSpeechHeld || window.__scClipBusy) return;
    if (window.__scStreamAlertBusy && window.__scSpeechHeld.withAlert !== true) return;
    var held = window.__scSpeechHeld;
    window.__scSpeechHeld = null;
    playSpeech(held);
  }, 200);

  setInterval(function () {
    if (!ttsSocket) return;
    const now = Date.now();
    const reason = ttsSocketShouldDrop({
      phase: ttsPhase,
      ageMs: ttsPhase === "connecting" ? now - ttsOpenedAt : 0,
      silentMs: ttsPhase === "open" ? now - ttsLastRx : 0,
    });
    if (reason) {
      retireTtsSocket();
      scheduleTtsReconnect();
      return;
    }
    if (ttsPhase !== "open" || ttsSocket.readyState !== WebSocket.OPEN) return;
    if (now - ttsLastRx < TTS_SOCKET_PING_MS || now - ttsLastPing < TTS_SOCKET_PING_MS) return;
    ttsLastPing = now;
    try {
      ttsSocket.send(JSON.stringify({ type: "tts-ping" }));
    } catch {
      retireTtsSocket();
      scheduleTtsReconnect();
    }
  }, 1000);

  connectTts();
})();
