import { createHash } from "node:crypto";
import { brand } from "../../shared/brand";
import { DEFAULT_FONT } from "../../shared/chat-overlay";
import { overlayAsset } from "../../shared/overlay-address";
import { PAGE_TICKETS_SENTINEL } from "../overlay-tickets";
import { renderOverlay } from "../overlay-script";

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
  const connectionPath = overlayAsset(prefix, "/overlay/alerts/connection");
  const mediaPath = overlayAsset(prefix, "/overlay/media/");
  const clipPath = overlayAsset(prefix, "/overlay/action-clip/");
  const soundPath = overlayAsset(prefix, "/overlay/action-sound/");
  const timerSoundPath = overlayAsset(prefix, "/overlay/timer-sound/");
  const socketPath = overlayAsset(prefix, "/ws/alerts");
  const shoutoutPrefix = overlayAsset(prefix, "/overlay/shoutout-clip/");
  const shoutoutDone = overlayAsset(prefix, "/overlay/shoutout-clip/done");
  const fontList = overlayAsset(prefix, "/overlay/fonts");
  const fontPrefix = overlayAsset(prefix, "/overlay/font/");
  const script = renderOverlay("alerts", {
    scTokenFontStyleId: JSON.stringify("sc-alert-faces"),
    scTokenDefaultFont: JSON.stringify(DEFAULT_FONT),
    scTokenFontList: JSON.stringify(fontList),
    scTokenFontPrefix: JSON.stringify(fontPrefix),
    scTokenDonePath: JSON.stringify(donePath),
    scTokenLogPath: JSON.stringify(logPath),
    scTokenConnectionPath: JSON.stringify(connectionPath),
    scTokenMediaPath: JSON.stringify(mediaPath),
    scTokenClipPath: JSON.stringify(clipPath),
    scTokenSoundPath: JSON.stringify(soundPath),
    scTokenTimerSoundPath: JSON.stringify(timerSoundPath),
    scTokenSocketPath: JSON.stringify(socketPath),
    scTokenShoutoutPrefix: JSON.stringify(shoutoutPrefix),
    scTokenShoutoutDone: JSON.stringify(shoutoutDone),
    scTokenTickets: PAGE_TICKETS_SENTINEL,
  });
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
    #shoutout-stage { display: none; position: absolute; left: 50%; top: 12%; width: 640px; height: 420px; transform: translateX(-50%); z-index: 6; pointer-events: none; background: transparent; }
    #shoutout-stage video, #shoutout-stage iframe { position: relative; display: block; width: 100%; height: calc(100% - 84px); border: 0; background: #16161a; object-fit: contain; }
    .shoutout-card { margin-top: 8px; padding: 8px 12px; background: #1c1c1f; color: #f4f4f5; border: 1px solid #3a3a40; border-radius: 8px; text-align: center; font: 600 18px ${DEFAULT_FONT}; line-height: 1.3; }
    .shoutout-channel, .shoutout-title { font-weight: 500; color: #c8c8d0; font-size: 15px; }
  </style>
</head>
<body>
  <script>
${script}
  </script>
</body>
</html>`;
}
