import { brand } from "../../shared/brand";
import { DEFAULT_FONT } from "../../shared/chat-overlay";
import { overlayAsset } from "../../shared/overlay-address";
import { PAGE_TICKETS_SENTINEL } from "../overlay-tickets";
import { renderOverlay } from "../overlay-script";
import { bakeOverlayPage } from "../redeems/overlay-page";

/** Transparent OBS page. Filtering happens in the app; this page only paints frames. */
export function buildChatOverlayPage(version: string, prefix = ""): { html: string; hash: string } {
  return bakeOverlayPage(pageTemplate(prefix), version);
}

function pageTemplate(prefix: string): string {
  const socketPath = overlayAsset(prefix, "/ws/overlay-chat");
  const fontList = overlayAsset(prefix, "/overlay/fonts");
  const fontPrefix = overlayAsset(prefix, "/overlay/font/");
  const script = renderOverlay("chat", {
    scTokenFontStyleId: JSON.stringify("sc-chat-faces"),
    scTokenDefaultFont: JSON.stringify(DEFAULT_FONT),
    scTokenFontList: JSON.stringify(fontList),
    scTokenFontPrefix: JSON.stringify(fontPrefix),
    scTokenChatSocket: JSON.stringify(`${socketPath}?preset=`),
    scTokenTickets: PAGE_TICKETS_SENTINEL,
  });
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Cache-Control" content="no-store" />
  <title>${brand.displayName} chat</title>
  <style>
    html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: transparent; }
    body { position: relative; }
    #log {
      position: absolute;
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      padding: 8px 10px;
      overflow: hidden;
      background: transparent;
    }
    .row { display: flex; flex: 0 0 auto; gap: 8px; align-items: flex-start; max-width: 100%; margin: 3px 0; padding: 4px 10px; border-radius: 12px; line-height: 1.25; justify-content: flex-start; }
    .body { min-width: 0; text-align: left; }
    .name { font-weight: 700; margin-right: 6px; }
    .badges { display: inline-flex; gap: 3px; margin-right: 6px; vertical-align: middle; }
    .badge { height: 1.15em; width: auto; vertical-align: middle; }
    .amount { font-size: 0.72em; font-weight: 800; background: #E8A84A; color: #14224C; border-radius: 999px; padding: 0 6px; margin-right: 6px; }
    .notice { display: block; opacity: 0.8; font-size: 0.72em; margin-bottom: 2px; }
    .emote { height: 1.5em; vertical-align: middle; }
    .action { font-style: italic; }
    .platform { width: 1em; height: 1em; flex: none; margin-top: 0.2em; }
  </style>
</head>
<body>
  <div id="log"></div>
  <script>
${script}
  </script>
</body>
</html>`;
}
