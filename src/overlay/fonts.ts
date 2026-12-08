/**
 * Font helpers inlined into each overlay host page.
 * Widget documents do not receive this. They cannot fetch the font list.
 *
 * `scTokenFontStyleId` and `scTokenDefaultFont` are replaced with string
 * literals when the page is served. Each host page uses its own style id.
 */

declare const scTokenFontStyleId: string;
declare const scTokenDefaultFont: string;

interface FontFaceRecord {
  id?: string;
}

interface FontListBody {
  fonts?: FontFaceRecord[];
}

interface FontStyle extends CSSStyleDeclaration {
  fontSmooth: string;
  webkitFontSmoothing: string;
}

export var scFontFaces: { id: string }[] = [];
export var SC_DEFAULT_FONT = scTokenDefaultFont;

export function scFontIdOk(id: string): boolean {
  return typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
}

export function scFamily(id: string): string {
  if (!scFontIdOk(id)) return SC_DEFAULT_FONT;
  for (var i = 0; i < scFontFaces.length; i++) if (scFontFaces[i] && scFontFaces[i].id === id) return '"sc-' + id + '", ' + SC_DEFAULT_FONT;
  return SC_DEFAULT_FONT;
}

export function scSmoothing(el: HTMLElement | null, on: boolean): void {
  if (!el || !el.style) return;
  if (on === false) {
    (el.style as FontStyle).webkitFontSmoothing = "none";
    (el.style as FontStyle).fontSmooth = "never";
    (el.style as FontStyle).textRendering = "geometricPrecision";
  } else {
    (el.style as FontStyle).webkitFontSmoothing = "";
    (el.style as FontStyle).fontSmooth = "";
    (el.style as FontStyle).textRendering = "";
  }
}

export function scPaint(el: HTMLElement | null, id: string, size: number, smoothing: boolean, fallbackSize: number): void {
  if (!el || !el.style) return;
  var numeric = Number(size);
  var px = Number.isFinite(numeric) ? Math.round(numeric) : fallbackSize;
  el.style.fontFamily = scFamily(id);
  el.style.fontSize = px + "px";
  scSmoothing(el, smoothing);
}

export function scInstallFaces(fonts: FontFaceRecord[] | null | undefined, urlPrefix: string): void {
  scFontFaces = [];
  var css = "";
  var list = Array.isArray(fonts) ? fonts : [];
  for (var i = 0; i < list.length; i++) {
    var font = list[i];
    if (!font || !scFontIdOk(font.id as string)) continue;
    scFontFaces.push({ id: font.id as string });
    css += '@font-face{font-family:"sc-' + font.id + '";src:url("' + urlPrefix + font.id + '")}';
  }
  var node = document.getElementById(scTokenFontStyleId);
  if (!node) {
    node = document.createElement("style");
    node.id = scTokenFontStyleId;
    if (document.head) document.head.append(node);
  }
  node.textContent = css;
}

export function scLoadFaces(listUrl: string, urlPrefix: string, done?: () => void): void {
  var finish = function () { if (done) done(); };
  try {
    fetch(listUrl).then(function (res) { return res.json(); }).then(function (body: FontListBody | null) {
      scInstallFaces(body && body.fonts, urlPrefix);
      finish();
    }).catch(finish);
  } catch { finish(); }
}
