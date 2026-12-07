import { createHash } from "node:crypto";
import { brand } from "../../shared/brand";
import { DEFAULT_FONT } from "../../shared/chat-overlay";
import { fontClientPrelude } from "../../shared/font-file";
import { overlayAsset } from "../../shared/overlay-address";

export interface OverlayHello {
  type: "hello";
  service: typeof brand.healthService;
  version: string;
  overlayHash: string;
}

/** Reload when the app is serving a different overlay build than the page that is open. */
export function overlayShouldReload(bakedHash: string, message: { type?: string; overlayHash?: string }): boolean {
  return message.type === "hello" && typeof message.overlayHash === "string" && message.overlayHash.length > 0 && message.overlayHash !== bakedHash;
}

export function overlayHelloMessage(version: string, overlayHash: string): OverlayHello {
  return { type: "hello", service: brand.healthService, version, overlayHash };
}

export function bakeOverlayPage(template: string, version: string): { html: string; hash: string } {
  const hashed = template.replaceAll("__VERSION__", version).replaceAll("__HASH__", "");
  const hash = createHash("sha256").update(hashed).digest("hex").slice(0, 12);
  return { html: template.replaceAll("__VERSION__", version).replaceAll("__HASH__", hash), hash };
}

export function buildAlertsPage(version: string, prefix = ""): { html: string; hash: string } {
  return bakeOverlayPage(pageTemplate(prefix), version);
}

function pageTemplate(prefix: string): string {
  const donePath = overlayAsset(prefix, "/overlay/alerts/done");
  const logPath = overlayAsset(prefix, "/overlay/alerts/log");
  const mediaPath = overlayAsset(prefix, "/overlay/media/");
  const clipPath = overlayAsset(prefix, "/overlay/action-clip/");
  const soundPath = overlayAsset(prefix, "/overlay/action-sound/");
  const timerSoundPath = overlayAsset(prefix, "/overlay/timer-sound/");
  const socketPath = overlayAsset(prefix, "/ws/alerts");
  const fontList = overlayAsset(prefix, "/overlay/fonts");
  const fontPrefix = overlayAsset(prefix, "/overlay/font/");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Cache-Control" content="no-store" />
  <title>${brand.displayName} alerts</title>
  <style>
    html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: transparent; }
    video, img { position: absolute; object-fit: contain; background: transparent; }
    audio { display: none; }
    .action-clip { display: none; position: absolute; left: 50%; top: 16%; width: 40%; height: 40%; object-fit: contain; transform: translateX(-50%); background: transparent; }
    .action-caption { position: absolute; left: 50%; bottom: 10%; width: 70%; transform: translateX(-50%); color: #fff; font: 600 42px ${DEFAULT_FONT}; text-align: center; text-shadow: 0 2px 6px #000; }
  </style>
</head>
<body>
  <script>
    ${fontClientPrelude(DEFAULT_FONT, "sc-alert-faces")}
    scLoadFaces(${JSON.stringify(fontList)}, ${JSON.stringify(fontPrefix)}, function () { paintAlertCaption(); });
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
    function paintAlertCaption() {
      scPaint(actionCaption, alertFontId, 42, alertSmoothing, 42);
      actionCaption.style.fontWeight = "600";
      actionCaption.style.textAlign = "center";
    }
    const timerAudio = document.createElement("audio");
    document.body.append(video, image, audio, actionAudio, actionImage, actionVideo, actionCaption, timerAudio);
    let jobId = "";
    let cutoff = 0;
    let reloading = false;
    var alertMaster = 1;

    function setMixedVolume(el, raw) {
      var level = Math.max(0, Math.min(1, Number(raw) || 0));
      el.dataset.raw = String(level);
      el.volume = Math.max(0, Math.min(1, level * alertMaster));
    }

    function applyAlertMaster() {
      [video, audio, actionAudio, actionVideo].forEach(function (el) {
        if (!el.dataset.raw) return;
        el.volume = Math.max(0, Math.min(1, Number(el.dataset.raw) * alertMaster));
      });
    }

    function hide() {
      clearTimeout(cutoff);
      video.pause();
      audio.pause();
      video.removeAttribute("src");
      audio.removeAttribute("src");
      image.removeAttribute("src");
      video.load();
      jobId = "";
    }

    function finish() {
      const id = jobId;
      hide();
      if (!id) return;
      fetch("${donePath}", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: id })
      }).catch(function () {});
    }

    function place(el, box) {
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

    function reportMissingBox(job) {
      fetch("${logPath}", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "alert played with no placement box",
          overlayHash: OVERLAY_HASH,
          version: OVERLAY_VERSION,
          jobId: job && job.id ? job.id : ""
        })
      }).catch(function () {});
    }

    function play(job) {
      hide();
      jobId = job.id;
      const url = "${mediaPath}" + encodeURIComponent(job.rewardId) + "?job=" + encodeURIComponent(job.id);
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
        setMixedVolume(el, volume);
        el.src = url;
        el.play().catch(function () { finish(); });
        el.onended = finish;
        el.onerror = finish;
      } else {
        image.src = url;
      }
      const limit = job.media === "image" ? (job.maxDurationMs || 5000) : job.maxDurationMs;
      if (limit) cutoff = setTimeout(finish, limit);
    }

    var actionQueue = [];
    var actionBusy = false;
    var actionToken = 0;
    var actionTimer = 0;

    function clearActionClip() {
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

    function enqueueAction(job) {
      if (!job) return;
      while (actionQueue.length >= 4) actionQueue.shift();
      actionQueue.push(job);
      if (!actionBusy) nextAction();
    }

    function captionHas(title, part) {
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

    function nextAction() {
      var job = actionQueue.shift();
      actionToken += 1;
      var token = actionToken;
      clearActionClip();
      if (!job) { actionBusy = false; return; }
      actionBusy = true;
      var title = typeof job.title === "string" ? job.title : "";
      var extras = [job.user, job.amount, job.text].filter(function (part) { return !captionHas(title, part); });
      actionCaption.textContent = [title].concat(extras).filter(function (part) { return part; }).join(" ");
      var duration = Math.max(1000, Math.min(30000, Number(job.durationMs) || 5000));
      var advance = function () {
        if (token !== actionToken) return;
        nextAction();
      };
      actionTimer = setTimeout(advance, duration);
      var clip = typeof job.clip === "string" ? job.clip : (typeof job.id === "string" ? job.id : "");
      if (!/^[a-f0-9]{32}$/.test(clip)) return;
      var media = job.media === "image" || job.media === "video" || job.media === "audio" ? job.media : "audio";
      if (media === "image") {
        placeAction(actionImage, job.box);
        actionImage.onerror = advance;
        actionImage.src = "${clipPath}" + clip;
        return;
      }
      var el = media === "video" ? actionVideo : actionAudio;
      if (media === "video") placeAction(actionVideo, job.box);
      el.onended = advance;
      el.onerror = advance;
      setMixedVolume(el, Math.max(0, Math.min(1, Number(job.volume) || 0)));
      el.src = (media === "audio" && job.type === "action-sound" ? "${soundPath}" : "${clipPath}") + clip;
      el.play().catch(advance);
    }

    function placeAction(el, box) {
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

    function playActionSound(message) {
      if (!message || typeof message.id !== "string") return;
      enqueueAction({ type: "action-sound", media: "audio", id: message.id, volume: message.volume, durationMs: 30000 });
    }

    function playOverlayAlert(message) {
      if (!message) return;
      enqueueAction(message);
    }

    function connect() {
      const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "${socketPath}");
      socket.onmessage = function (event) {
        if (reloading) return;
        let message;
        try { message = JSON.parse(event.data); } catch (err) { return; }
        if (message.type === "hello") {
          if (message.overlayHash && message.overlayHash !== OVERLAY_HASH) {
            reloading = true;
            location.reload();
            return;
          }
          socket.send(JSON.stringify({ type: "overlay-hello", version: OVERLAY_VERSION, overlayHash: OVERLAY_HASH }));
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
        }
        if (message.type === "alert-stop") hide();
        if (message.type === "alert-play" && message.job) play(message.job);
        if (message.type === "action-sound") playActionSound(message);
        if (message.type === "overlay-alert") playOverlayAlert(message);
        if (message.type === "overlay-alert-skip" && actionBusy) nextAction();
        if (message.type === "overlay-alert-clear") {
          actionQueue = [];
          actionToken += 1;
          clearActionClip();
          actionBusy = false;
        }
        if (message.type === "sound-timer-stop") stopTimerAudio(message.timerId);
        if (message.type === "sound-timer-play") playTimerAudio(message);
      };
      socket.onclose = function () { if (!reloading) setTimeout(connect, 1000); };
    }

    var timerQueue = [];
    var timerBusy = false;
    var timerToken = 0;
    var timerCurrentId = "";

    function stopTimerAudio(timerId) {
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

    function playTimerAudio(message) {
      if (!message || typeof message.id !== "string" || !/^[a-f0-9]{32}$/.test(message.id)) return;
      if (timerQueue.length >= 8) timerQueue.shift();
      timerQueue.push(message);
      if (!timerBusy) nextTimerAudio();
    }

    function nextTimerAudio() {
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
      timerAudio.src = "${timerSoundPath}" + message.id;
      timerAudio.onended = advance;
      timerAudio.onerror = advance;
      timerAudio.play().catch(advance);
    }

    connect();
  </script>
</body>
</html>`;
}
