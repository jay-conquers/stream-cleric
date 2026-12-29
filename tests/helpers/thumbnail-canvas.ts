/**
 * A real canvas-backed overlay renderer for tests (#913).
 *
 * It loads the exact same page the desktop app loads in a hidden Electron
 * window, in an installed Chrome/Chromium through puppeteer-core. When no
 * browser is installed the caller skips, the same way the overlay browser
 * tests do. The renderer runs the real spec and real text measurement.
 */

import type { Browser, Page } from "puppeteer-core";
import { overlayRenderRequest, type ThumbnailOverlayRenderer } from "../../src/main/highlights/thumbnail-overlay";
import { runOverlayRender, thumbnailOverlayHtml } from "../../src/main/highlights/thumbnail-overlay-page";
import type { ThumbnailFormat, ThumbnailStyleProfile } from "../../src/shared/thumbnail-style";
import { findBrowser, launchBrowser } from "./browser";

export interface CanvasOverlayRenderer {
  renderer: ThumbnailOverlayRenderer;
  close(): Promise<void>;
}

export async function createCanvasOverlayRenderer(): Promise<CanvasOverlayRenderer | null> {
  const found = findBrowser();
  if ("reason" in found) return null;
  const browser: Browser = await launchBrowser(found);
  const page: Page = await browser.newPage();
  await page.setContent(thumbnailOverlayHtml(), { waitUntil: "load" });
  const execute = (script: string): Promise<unknown> =>
    page.evaluate((code) => Promise.resolve(window.eval(code) as unknown), script);

  return {
    renderer: {
      render(profile: ThumbnailStyleProfile, format: ThumbnailFormat, line1: string, line2: string): Promise<Uint8Array> {
        return overlayRenderRequest(profile, format, line1, line2).then((request) => runOverlayRender(execute, request));
      },
      renderPreview(
        profile: ThumbnailStyleProfile,
        format: ThumbnailFormat,
        line1: string,
        line2: string,
        backgroundFile: string,
      ): Promise<Uint8Array> {
        return overlayRenderRequest(profile, format, line1, line2, backgroundFile)
          .then((request) => runOverlayRender(execute, request));
      },
    },
    close: () => browser.close(),
  };
}
