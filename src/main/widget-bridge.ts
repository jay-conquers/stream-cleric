/**
 * Page script for package widgets. It is text inside the layout shell.
 * It does not load package files and it does not run them here.
 */
export const widgetBridgeJs = `
  var widgetFrames = {};
  var widgetHidden = {};
  var widgetQueue = [];
  var previewSounds = false;
  function flushWidgetQueue() {
    if (typeof socket === "undefined" || !socket || socket.readyState !== 1) return;
    var queued = widgetQueue;
    widgetQueue = [];
    for (var i = 0; i < queued.length; i++) {
      try { socket.send(queued[i]); } catch (err) {}
    }
  }
  function paintPackage(widget) {
    var root = document.getElementById("layout-widgets");
    if (!root || !widget || !widget.id) return false;
    var hidden = !widget.transform || !!widget.hidden;
    var el = document.getElementById("widget-" + widget.id);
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
        fillText(el, (widget.name || "Package") + "\\n" + "Package not installed.", 28);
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
      frame.setAttribute("src", "/overlay/widget/" + encodeURIComponent(widget.id));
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
  function forgetWidget(id) {
    delete widgetFrames[id];
    delete widgetHidden[id];
  }
  function playWidgetSound(payload) {
    var allowed = editorPreview ? previewSounds : audioOwner;
    if (!allowed || !payload) return;
    var url = typeof payload.url === "string" ? payload.url : "";
    if (url.indexOf("/overlay/") !== 0) return;
    var el = document.getElementById("widget-sound");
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
  function deliverWidget(payload) {
    if (!payload || typeof payload.id !== "string") return;
    var frame = widgetFrames[payload.id];
    if (!frame || !frame.contentWindow) return;
    var files = payload.files || [];
    var fonts = payload.fonts || [];
    var jobs = [];
    var fontJobs = [];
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
        } catch (err) {}
      });
    }).catch(function () {});
  }
  function fetchWidgetFile(file) {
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
    var text = "";
    try { text = JSON.stringify({ type: "widget-up", id: id, message: message }); } catch (err) { return; }
    if (!text || text.length > 65536) return;
    if (typeof socket === "undefined" || !socket || socket.readyState !== 1) {
      if (widgetQueue.length < 32) widgetQueue.push(text);
      return;
    }
    try { socket.send(text); } catch (err) {}
  });
`;
