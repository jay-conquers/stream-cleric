import { ACTION_KIND_LABELS } from "../../shared/actions-form";
import { DEFAULT_FONT } from "../../shared/chat-overlay";
import { overlayAsset } from "../../shared/overlay-address";
import type { LayoutMessage, ResolvedLayout, ResolvedWidget } from "../../shared/overlay-layout";
import { PAGE_TICKETS_SENTINEL, SOCKET_AUTH_ENFORCED } from "../overlay-tickets";
import { renderOverlay } from "../overlay-script";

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
  /** The chat sub-document's per-page `doc` credential (design §4). */
  chatDocTicket?: string;
}): string {
  const prefix = input.prefix ?? "";
  if (input.layer === "tts") return buildTtsOverlayPage(prefix);
  if (input.layer === "chat" || !input.alertsHtml) return input.chatHtml;
  if (input.layer === "alerts") return input.alertsHtml;
  const query = new URLSearchParams();
  if (input.preset) query.set("preset", input.preset);
  if (input.chatDocTicket) query.set("doc", input.chatDocTicket);
  const search = query.toString().replaceAll("+", "%20");
  const frame =
    `<iframe title="Chat" src="${overlayAsset(prefix, "/overlay/chat")}${search ? `?${search}` : ""}" allow="autoplay" ` +
    `style="position:absolute;left:0;top:0;width:1920px;height:1080px;border:0;background:transparent;pointer-events:none"></iframe>`;
  const withChat = input.alertsHtml.includes("<body>")
    ? input.alertsHtml.replace("<body>", `<body>${frame}`)
    : `${frame}${input.alertsHtml}`;
  const tail = `${ttsLayerMarkup(prefix)}${pollLayerMarkup(prefix)}`;
  return withChat.includes("</body>")
    ? withChat.replace("</body>", `${tail}</body>`)
    : `${withChat}${tail}`;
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
export function buildLayoutShell(input: {
  alertsHtml: string;
  message: LayoutMessage;
  prefix?: string;
  editor?: boolean;
  /** The chat sub-document's per-page `doc` credential (design §4). */
  chatDocTicket?: string;
  /** The server's actual enforcement state; defaults to the staging flag. */
  enforce?: boolean;
}): string {
  const prefix = input.prefix ?? "";
  const layout = input.message.layout;
  const alerts = layout.widgets.find((widget) => widget.type === "builtin.alerts");
  const hidden = !alerts || alerts.hidden;
  const style = layoutShellStyle(layout.width, layout.height, input.editor === true);
  let html = input.alertsHtml;
  html = html.includes("</head>") ? html.replace("</head>", `${style}</head>`) : `${style}${html}`;
  const body = hidden ? `<body class="alerts-hidden">` : `<body>`;
  html = html.includes("<body>") ? html.replace("<body>", body) : `${body}${html}`;
  const frames = layoutFrames(prefix, layout, input.editor === true, input.chatDocTicket);
  html = html.includes(body) ? html.replace(body, `${body}${frames}`) : `${frames}${html}`;
  const tail = `${ttsLayerMarkup(prefix)}<script>${layoutShellScript(overlayAsset(prefix, "/ws/layout"), input.message, input.enforce)}</script>`;
  return html.includes("</body>") ? html.replace("</body>", `${tail}</body>`) : `${html}${tail}`;
}

/** Client script for `/ws/layout`. It must not start audio or reload the page except after an auth refusal. */
export function layoutShellScript(socketPath: string, message: LayoutMessage, enforce: boolean = SOCKET_AUTH_ENFORCED): string {
  const initial = JSON.stringify(message).replace(/</g, "\\u003c");
  const root = socketPath.endsWith("/ws/layout") ? socketPath.slice(0, -"/ws/layout".length) : "";
  return renderOverlay("layout", {
    scTokenFontStyleId: JSON.stringify("sc-layout-faces"),
    scTokenDefaultFont: JSON.stringify(DEFAULT_FONT),
    scTokenFontList: JSON.stringify(`${root}/overlay/fonts`),
    scTokenFontPrefix: JSON.stringify(`${root}/overlay/font/`),
    scTokenSocketPath: JSON.stringify(socketPath),
    scTokenKindLabels: JSON.stringify(ACTION_KIND_LABELS),
    scTokenInitialLayout: initial,
    scTokenEnforce: JSON.stringify(enforce),
    scTokenTickets: PAGE_TICKETS_SENTINEL,
  });
}

function layoutShellStyle(width: number, height: number, editor: boolean): string {
  const w = Math.round(width);
  const h = Math.round(height);
  const editorCss = editor
    ? "html, body { color-scheme: normal; background: transparent; }"
    : "";
  return `<style id="layout-shell">
    html, body { width: ${w}px; height: ${h}px; pointer-events: none; }
    body > video:not(#tts-clip), body > img, body > .action-caption, body > .stream-alert { z-index: var(--alerts-z, 2); }
    body.alerts-hidden > video:not(#tts-clip), body.alerts-hidden > img, body.alerts-hidden > .action-caption, body.alerts-hidden > .stream-alert { visibility: hidden; }
    #chat-frame, #speech-frame, #layout-widgets { pointer-events: none; overflow: hidden; background: transparent; border: 0; }
    #layout-widgets { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
    #tts-clip { z-index: 4; }
    @keyframes layout-fade { from { opacity: 0 } to { opacity: 1 } }
    ${editorCss}
  </style>`;
}

function layoutFrames(prefix: string, layout: ResolvedLayout, editor = false, chatDocTicket?: string): string {
  const chat = layout.widgets.find((widget) => widget.type === "builtin.chat");
  const speech = layout.widgets.find((widget) => widget.type === "builtin.speech");
  const preset = chat && typeof chat.settings.presetId === "string" ? chat.settings.presetId : "default";
  const query = new URLSearchParams({ fit: "widget", preset });
  if (editor) query.set("editor", "1");
  if (chatDocTicket) query.set("doc", chatDocTicket);
  const src = `${overlayAsset(prefix, "/overlay/chat")}?${query.toString().replaceAll("+", "%20")}`;
  const chatSrc = chat && !chat.hidden ? ` src="${src}"` : "";
  const alerts = layout.widgets.find((widget) => widget.type === "builtin.alerts");
  const alertsOutline = editor ? `<div id="alerts-outline" style="${frameStyle(alerts)}"></div>` : "";
  const shoutout = layout.widgets.find((widget) => widget.type === "builtin.shoutout");
  return `<iframe id="chat-frame" title="Chat" data-src="${src}"${chatSrc} allow="autoplay" style="${frameStyle(chat)}"></iframe><div id="speech-frame" style="${frameStyle(speech)}"></div><div id="shoutout-frame" style="${frameStyle(shoutout)}"></div>${alertsOutline}<div id="layout-widgets"></div>`;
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

/** Shown on the one overlay page when the layout editor is off. The layout shell paints a Poll widget instead. */
function pollLayerMarkup(prefix: string): string {
  const script = renderOverlay("poll", {
    scTokenSocketPath: JSON.stringify(overlayAsset(prefix, "/ws/polls")),
    scTokenTickets: PAGE_TICKETS_SENTINEL,
  });
  return `<script>\n${script}\n</script>`;
}

function ttsLayerMarkup(prefix: string): string {
  const socketPath = overlayAsset(prefix, "/ws/tts");
  const fontPrefix = overlayAsset(prefix, "/overlay/font/");
  const fontList = overlayAsset(prefix, "/overlay/fonts");
  const cardPath = overlayAsset(prefix, "/overlay/tts-card");
  const script = renderOverlay("tts", {
    scTokenFontStyleId: JSON.stringify("sc-tts-faces"),
    scTokenDefaultFont: JSON.stringify(DEFAULT_FONT),
    scTokenFontList: JSON.stringify(fontList),
    scTokenFontPrefix: JSON.stringify(fontPrefix),
    scTokenCardQuery: JSON.stringify(cardPath + "?v="),
    scTokenSocketPath: JSON.stringify(socketPath),
    scTokenTickets: PAGE_TICKETS_SENTINEL,
  });
  return `<div id="tts-card" style="display:none;position:absolute;left:50%;top:8%;transform:translateX(-50%);max-width:70%;color:#fff;font:600 42px var(--tts-font, ${DEFAULT_FONT});text-align:center;text-shadow:0 2px 6px #000"></div>
<video id="tts-clip" style="display:none;position:absolute;left:50%;top:16%;width:40%;height:40%;object-fit:contain;transform:translateX(-50%);background:transparent" playsinline></video>
<script>\n${script}\n</script>`;
}
