import { createHash } from "node:crypto";
import { brand } from "../../shared/brand";
import { DEFAULT_FONT } from "../../shared/chat-overlay";
import { overlayAsset } from "../../shared/overlay-address";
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
  const mediaPath = overlayAsset(prefix, "/overlay/media/");
  const clipPath = overlayAsset(prefix, "/overlay/action-clip/");
  const soundPath = overlayAsset(prefix, "/overlay/action-sound/");
  const timerSoundPath = overlayAsset(prefix, "/overlay/timer-sound/");
  const socketPath = overlayAsset(prefix, "/ws/alerts");
  const fontList = overlayAsset(prefix, "/overlay/fonts");
  const fontPrefix = overlayAsset(prefix, "/overlay/font/");
  const script = renderOverlay("alerts", {
    scTokenFontStyleId: JSON.stringify("sc-alert-faces"),
    scTokenDefaultFont: JSON.stringify(DEFAULT_FONT),
    scTokenFontList: JSON.stringify(fontList),
    scTokenFontPrefix: JSON.stringify(fontPrefix),
    scTokenDonePath: JSON.stringify(donePath),
    scTokenLogPath: JSON.stringify(logPath),
    scTokenMediaPath: JSON.stringify(mediaPath),
    scTokenClipPath: JSON.stringify(clipPath),
    scTokenSoundPath: JSON.stringify(soundPath),
    scTokenTimerSoundPath: JSON.stringify(timerSoundPath),
    scTokenSocketPath: JSON.stringify(socketPath),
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
  </style>
</head>
<body>
  <script>
${script}
  </script>
</body>
</html>`;
}
