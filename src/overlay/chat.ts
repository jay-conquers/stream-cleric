/**
 * Browser script for /overlay/chat.
 * Paths are scToken* identifiers replaced when the page is served.
 */
import { scLoadFaces, scPaint } from "./fonts.ts";
import { applyTicketRefresh, socketStatusProbePath, withSocketTicket } from "../shared/page-tickets.ts";
import { socketFailureAction } from "../shared/overlay-auth-recovery.ts";

declare const scTokenFontList: string;
declare const scTokenFontPrefix: string;
declare const scTokenChatSocket: string;
declare const scTokenTickets: Record<string, string>;

declare global {
  interface Window {
    __layoutSpeechFrame?: boolean;
    __layoutSpeechHidden?: boolean;
  }
}

(function () {
const OVERLAY_HASH = "__HASH__";
    const OVERLAY_VERSION = "__VERSION__";
    void OVERLAY_VERSION.slice(0);
    const PRESET = new URLSearchParams(location.search).get("preset") || "default";
    const FIT_WIDGET = new URLSearchParams(location.search).get("fit") === "widget";
    const SOCKET_PATHNAME = new URL(scTokenChatSocket, location.href).pathname;
    var scTickets: Record<string, string> = scTokenTickets;
    let reloading = false;
    let lastReloadAt = 0;

    function hexToRgba(hex: any, opacity: any) {
      const color = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : "#000000";
      const red = parseInt(color.slice(1, 3), 16);
      const green = parseInt(color.slice(3, 5), 16);
      const blue = parseInt(color.slice(5, 7), 16);
      return "rgba(" + red + ", " + green + ", " + blue + ", " + opacity + ")";
    }

    var lastChatStyle: any = null;
    var lastChatBox: any = null;
    scLoadFaces(scTokenFontList, scTokenFontPrefix, function () {
      if (lastChatStyle) applyStyle(lastChatStyle, lastChatBox);
    });

    function applyStyle(style: any, box: any) {
      lastChatStyle = style;
      lastChatBox = box;
      const log = document.getElementById("log") as HTMLElement;
      const rect = box && box.width ? box : { left: 0, top: 0, width: 1920, height: 1080 };
      var px = Math.round(Number(style.fontSize));
      scPaint(log, style.fontId, Number.isFinite(px) ? px : 28, style.smoothing !== false, 28);
      log.style.color = style.textColor;
      if (FIT_WIDGET) {
        document.documentElement.style.width = "100%";
        document.documentElement.style.height = "100%";
        document.body.style.width = "100%";
        document.body.style.height = "100%";
        log.style.left = "0";
        log.style.top = "0";
        log.style.width = "100%";
        log.style.height = "100%";
      } else {
        log.style.left = rect.left + "px";
        log.style.top = rect.top + "px";
        log.style.width = rect.width + "px";
        log.style.height = rect.height + "px";
      }
      log.style.margin = "0";
      log.style.textAlign = "left";
      log.style.alignItems = "stretch";
      log.style.justifyContent = style.direction === "bottom" ? "flex-end" : "flex-start";
      log.style.overflow = "hidden";
      const shadow = [];
      if (style.outline) shadow.push("1px 1px 0 #000", "-1px 1px 0 #000", "1px -1px 0 #000", "-1px -1px 0 #000");
      if (style.shadow) shadow.push("0 2px 4px rgba(0,0,0,.85)");
      log.style.textShadow = shadow.join(", ") || "none";
    }

    function icon(platform: any) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("class", "platform");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      if (platform === "test") {
        svg.setAttribute("fill", "#9aa4b2");
        path.setAttribute("d", "M4 4h16v16H4z");
      } else if (platform === "youtube") {
        svg.setAttribute("fill", "#ff4d4d");
        path.setAttribute("d", "M21.2 7.4a2.7 2.7 0 0 0-1.9-1.9C17.6 5 12 5 12 5s-5.6 0-7.3.5a2.7 2.7 0 0 0-1.9 1.9C2.3 9.1 2.3 12 2.3 12s0 2.9.5 4.6a2.7 2.7 0 0 0 1.9 1.9C6.4 19 12 19 12 19s5.6 0 7.3-.5a2.7 2.7 0 0 0 1.9-1.9c.5-1.7.5-4.6.5-4.6s0-2.9-.5-4.6zM10.2 15.1V8.9L15.6 12l-5.4 3.1z");
      } else {
        svg.setAttribute("fill", "#bf94ff");
        path.setAttribute("d", "M5 3h15v10.2l-4.2 4.2H12L9.2 20H7.2v-2.6H3V6.2L5 3zm2.1 2.1v10.4h3.2V18l2.6-2.5h3.6l2.4-2.4V5.1H7.1zm8.2 2.2h1.6v4.6h-1.6V7.3zm-4.2 0h1.6v4.6h-1.6V7.3z");
      }
      svg.append(path);
      return svg;
    }

    function safeOverlayImage(url: any) {
      if (typeof url !== "string") return false;
      try {
        var parsed = new URL(url);
      } catch {
        return false;
      }
      if (parsed.protocol === "https:") {
        var allowed: Record<string, number> = {
          "static-cdn.jtvnw.net": 1,
          "cdn.betterttv.net": 1,
          "cdn.frankerfacez.com": 1,
          "cdn.7tv.app": 1,
          "yt3.ggpht.com": 1,
          "yt3.googleusercontent.com": 1,
          "i.ytimg.com": 1,
          "lh3.googleusercontent.com": 1,
          "files.kick.com": 1
        };
        return allowed[parsed.hostname] === 1 && !parsed.username;
      }
      if (parsed.protocol !== "http:") return false;
      if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") return false;
      var hash = parsed.pathname.slice("/emote/".length);
      return parsed.pathname === "/emote/" + hash && /^[a-f0-9]{64}$/.test(hash);
    }

    function lineEl(line: any, style: any) {
      const row = document.createElement("div");
      row.className = "row";
      row.style.opacity = String(line.opacity == null ? 1 : line.opacity);
      row.style.justifyContent = "flex-start";
      row.style.background = style.background === "pill" ? hexToRgba(style.backgroundColor, style.backgroundOpacity) : "transparent";
      if (style.showPlatformIcons) row.append(icon(line.platform));
      const body = document.createElement("div");
      body.className = "body";
      if (line.notice) {
        const notice = document.createElement("span");
        notice.className = "notice";
        notice.textContent = line.notice;
        body.append(notice);
      }
      if (line.name) {
        const name = document.createElement("span");
        name.className = "name";
        name.style.color = line.nameColor || style.nameColor;
        name.textContent = line.name;
        body.append(name);
      }
      if (line.badges && line.badges.length) {
        const badges = document.createElement("span");
        badges.className = "badges";
        for (const badge of line.badges) {
          if (!badge.url || !safeOverlayImage(badge.url)) continue;
          const image = document.createElement("img");
          image.className = "badge";
          image.alt = "";
          image.src = badge.url;
          image.addEventListener("error", function () { image.remove(); });
          badges.append(image);
        }
        if (badges.childNodes.length) body.append(badges);
      }
      if (line.amount) {
        const amount = document.createElement("span");
        amount.className = "amount";
        amount.textContent = line.amount;
        body.append(amount);
      }
      const text = document.createElement("span");
      if (line.action) text.className = "action";
      for (const part of line.parts || []) {
        if (part.type === "emote" && safeOverlayImage(part.url)) {
          const image = document.createElement("img");
          image.className = "emote";
          image.alt = part.text || "";
          image.src = part.url;
          image.addEventListener("error", function () {
            image.replaceWith(document.createTextNode(part.text || ""));
          });
          text.append(image);
        } else {
          text.append(document.createTextNode(part.text || ""));
        }
      }
      body.append(text);
      row.append(body);
      return row;
    }

    var previewLines: any = [];
    var lastFrame: any = null;

    function render(frame: any) {
      if (!frame || !frame.style || !Array.isArray(frame.lines)) return;
      lastFrame = frame;
      applyStyle(frame.style, frame.box);
      const log = document.getElementById("log") as HTMLElement;
      const nodes = document.createDocumentFragment();
      const lines = frame.lines.concat(previewLines);
      for (const line of lines) nodes.append(lineEl(line, frame.style));
      log.replaceChildren(nodes);
      log.scrollTop = frame.style.direction === "down" ? log.scrollHeight : 0;
    }

    async function refuseOrReconnect(): Promise<void> {
      let status: number | null = null;
      try {
        const probe = await fetch(socketStatusProbePath(SOCKET_PATHNAME, "chat", scTickets), { cache: "no-store" });
        status = probe.status;
      } catch {
        status = null;
      }
      const framed = window.parent !== window;
      const plan = socketFailureAction({ framed, status, now: Date.now(), lastReloadAt });
      if (plan.action === "reload") {
        lastReloadAt = plan.reloadAt ?? Date.now();
        reloading = true;
        location.reload();
        return;
      }
      if (plan.action === "bubble") {
        try {
          if (framed) window.parent.postMessage({ type: "sc-auth-failed" }, window.location.origin);
        } catch {}
        return;
      }
      setTimeout(connect, 1000);
    }

    function connect() {
      if (reloading) return;
      var editorBit = "";
      try {
        if (new URLSearchParams(location.search).get("editor") === "1") editorBit = "&editor=1";
      } catch {}
      const socketPath = withSocketTicket(scTokenChatSocket + encodeURIComponent(PRESET) + editorBit, "chat", scTickets);
      const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + socketPath);
      let opened = false;
      socket.onopen = function () { opened = true; };
      socket.onmessage = function (event) {
        if (reloading) return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (applyTicketRefresh(scTickets, message)) return;
        if (message.type === "hello") {
          if (message.overlayHash && message.overlayHash !== OVERLAY_HASH) {
            reloading = true;
            location.reload();
          }
          return;
        }
        if (message.type === "preview-line" && message.line) {
          previewLines.push(message.line);
          if (previewLines.length > 8) previewLines = previewLines.slice(previewLines.length - 8);
          if (lastFrame) render(lastFrame);
          return;
        }
        if (message.type === "chat-frame") render(message);
      };
      socket.onclose = function () {
        if (reloading) return;
        if (!opened) {
          void refuseOrReconnect();
          return;
        }
        setTimeout(connect, 1000);
      };
    }
    connect();
})();
