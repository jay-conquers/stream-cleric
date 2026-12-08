/**
 * Bootstrap inlined into a package widget document.
 * The widget content security policy allows only inline scripts, so this
 * cannot be a separate URL. The package's own script stays inline beside it.
 */
(function () {
  var blobs: Record<string, string> = Object.create(null) as Record<string, string>;
  function rewrite(value: any): any {
    if (typeof value === "string") return Object.prototype.hasOwnProperty.call(blobs, value) ? blobs[value] : value;
    if (!value || typeof value !== "object") return value;
    var out: any = Array.isArray(value) ? [] : {};
    for (var key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      out[key] = rewrite(value[key]);
    }
    return out;
  }
  function paintStyle(): void {
    var style = document.getElementById("widget-style");
    if (!style || !style.textContent) return;
    style.textContent = style.textContent.replace(/url\("sc-asset:([^"]+)"\)/g, function (_all: string, name: string) {
      return blobs[name] ? "url(\"" + blobs[name] + "\")" : "none";
    });
  }
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.v !== 1 || data.type !== "font-faces") return;
    event.stopImmediatePropagation();
    var faces = data.faces || [];
    var css = "";
    for (var i = 0; i < faces.length; i++) {
      var face = faces[i];
      if (!face || typeof face.family !== "string" || !face.bytes) continue;
      var url = URL.createObjectURL(new Blob([face.bytes], { type: typeof face.mime === "string" ? face.mime : "font/ttf" }));
      var quoted = '"' + face.family.replace(/[\\"{}]/g, "") + '"';
      css += '@font-face{font-family:' + quoted + ';src:url("' + url + '")}';
    }
    var node = document.getElementById("widget-fonts");
    if (!node) {
      node = document.createElement("style");
      node.id = "widget-fonts";
      if (document.head) document.head.appendChild(node);
    }
    node.textContent = css;
  }, true);
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.v !== 1 || typeof data.type !== "string") return;
    if (data.type === "asset-bytes") {
      event.stopImmediatePropagation();
      var files = data.files || [];
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        if (!file || typeof file.name !== "string" || !file.bytes) continue;
        blobs[file.name] = URL.createObjectURL(new Blob([file.bytes], { type: typeof file.mime === "string" ? file.mime : "" }));
      }
      paintStyle();
      return;
    }
    if (data.type === "widget-load" || data.type === "widget-settings") {
      if (data.fieldData) data.fieldData = rewrite(data.fieldData);
      if (data.assets) data.assets = rewrite(data.assets);
    }
  });
})();
