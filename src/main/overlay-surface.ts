import type { ServerResponse } from "node:http";
import { ConfigGuard } from "../shared/config-guard";
import { chatBoxRect, projectChatOverlay, resolvePreset, type OverlayLine } from "../shared/chat-overlay";
import type { LiveValueKey } from "../shared/live-snapshot";
import type { StreamEvent } from "../shared/stream-event";
import type { ChatMessage } from "../shared/types";
import { registerAlertOverlayConnection } from "./alert-overlay-log";
import { ActionClips } from "./actions/overlay-sound";
import { buildChatOverlayPage } from "./chat/page";
import { EmoteImageCache, serveEmoteImage } from "./emotes/image-cache";
import { fontCatalogBody, FontLibrary, serveInstalledFont } from "./font-library";
import type { Logger } from "./logger";
import {
  applyPageTickets,
  authenticateDocument,
  documentResponseHeaders,
  logicalPage,
  mediaTicketAllowed,
  sendDocumentRefusal,
  sendMediaRefusal,
  serveTtsAudioClip,
  TTS_AUDIO_PREFIX,
  type LogicalOverlayPage,
} from "./overlay-documents";
import { buildOverlayDocumentPage } from "./overlay-page-builder";
import { serveLayoutMedia } from "./overlay-media";
import { createOverlayProducer, readChatOverlayFile } from "./overlay-producer";
import { buildAlertsPage, overlayHelloMessage } from "./redeems/overlay-page";
import { buildTtsOverlayPage } from "./redeems/combined-overlay";
import type { OverlayServer } from "./server";
import { readCardImage } from "./tts/card";
import { loadTtsSettings, ttsSettingsPath } from "./tts/settings-file";
import { serveWidgetDocument, WidgetHost } from "./widget-host";

/**
 * The hosted tenant-machine overlay surface (Phase 3 F1).
 *
 * Jay's topology ruling: the tenant machine runs a dedicated overlay-only
 * process beside the bot, not the desktop RuntimeCore. This module registers
 * the overlay route surface that process serves. It is composed only from the
 * desktop's shipped builders and handlers:
 *
 * - documents through the shipped page builders and `authenticateDocument`;
 * - the hosted claim path through the server auth's `verifyClaimTicket`;
 * - widgets through a real `WidgetHost` (its data providers report the bot
 *   feed's chat history and stream state, translated into the desktop's
 *   shapes; the alert/event slice is still absent);
 * - data-dir statics through `serveLayoutMedia`, `FontLibrary`,
 *   `EmoteImageCache`, and the TTS card reader;
 * - side doors through `server.checkSideDoor`;
 * - sockets through `OverlayServer` itself, including the chat page's
 *   `chat-frame` feed from the bot producer.
 *
 * Routes whose content or effect is produced by a live desktop engine register
 * their full shipped credential gate and then answer 404. They never fake the
 * success that engine would have produced. The alert queue and other desktop
 * producers still belong to later product waves.
 */
export interface OverlaySurfaceOptions {
  /** The tenant data directory (the same directory the bot runs in). */
  dir: string;
  log: Logger;
  /** The version baked into the page builders (the app's release version). */
  version: string;
  /**
   * The bot feed client. Omit it and the surface builds the shipped producer
   * from the hosted env (`STREAMCLERIC_OVERLAY_BOT_URL` and
   * `STREAMCLERIC_BOT_API_KEY`). Tests pass a fake with the same shape.
   */
  producer?: OverlayProducerSource;
}

/** What the surface needs from the producer. `OverlayProducer` implements it. */
export interface OverlayProducerSource {
  start(): void;
  stop(): void;
  recent(): ChatMessage[];
  recents(): StreamEvent[];
  lines(): OverlayLine[];
  live(): Partial<Record<LiveValueKey, string>>;
  onChat(listener: () => void): () => void;
  onStream(listener: () => void): () => void;
}

/**
 * Register the hosted overlay surface and return its teardown. The caller
 * stops the server, then calls `close()` so the feed client's socket and
 * backoff timer go away with the process.
 */
export function registerOverlaySurface(server: OverlayServer, options: OverlaySurfaceOptions): { close: () => void } {
  const guard = new ConfigGuard();
  const chat = buildChatOverlayPage(options.version);
  const alerts = buildAlertsPage(options.version);
  const fonts = new FontLibrary(options.dir);
  const emoteImages = new EmoteImageCache({ dir: options.dir, log: options.log });
  const producer = options.producer ?? createOverlayProducer({ dir: options.dir, log: options.log });
  const widgets = new WidgetHost({
    dir: options.dir,
    guard,
    send: (clientId, event) => server.sendTo(clientId, event),
    // No layout client is owned by this process, so no widget session exists.
    client: () => null,
    // The bot feed is the state source. Stream events belong to the alerts
    // slice, which is not built here; empty is that slice's real state.
    recents: () => producer.recents(),
    lines: () => producer.lines(),
    live: () => producer.live(),
    auth: { signer: () => server.overlayAuth.signer(), hosted: server.overlayAuth.hosted === true },
  });
  const chatClients = new Map<string, { preset: string }>();
  let chatTimer: NodeJS.Timeout | null = null;

  const pushChatFrame = (id: string, preset: string, now = Date.now()): void => {
    const style = resolvePreset(readChatOverlayFile(options.dir), preset);
    server.sendTo(id, {
      type: "chat-frame",
      style,
      box: chatBoxRect(style.box),
      lines: projectChatOverlay(producer.recent(), style, now),
    });
  };
  const pushChatToAll = (now = Date.now()): void => {
    for (const [id, client] of chatClients) pushChatFrame(id, client.preset, now);
  };
  // The shipped chat page paints whole frames; the producer owns the fade and
  // lifetime clock, exactly as the desktop stage does. No clients or no
  // lifetime means no timer.
  const ensureChatTick = (): void => {
    const file = readChatOverlayFile(options.dir);
    const needsFade =
      chatClients.size > 0 &&
      [...chatClients.values()].some((client) => resolvePreset(file, client.preset).lifetimeSeconds > 0);
    if (!needsFade) {
      if (chatTimer) clearInterval(chatTimer);
      chatTimer = null;
      return;
    }
    if (chatTimer) return;
    chatTimer = setInterval(() => pushChatToAll(), 250);
    chatTimer.unref?.();
  };
  const removeChatOpen = server.onSocketOpen((pathname, info) => {
    if (pathname !== "/ws/overlay-chat") return;
    chatClients.set(info.id, { preset: info.preset });
    server.sendTo(info.id, overlayHelloMessage(options.version, chat.hash));
    pushChatFrame(info.id, info.preset);
    ensureChatTick();
  });
  const removeChatClose = server.onSocketClose((pathname, info) => {
    if (pathname !== "/ws/overlay-chat") return;
    chatClients.delete(info.id);
    ensureChatTick();
  });
  const removeChatFeed = producer.onChat(() => {
    widgets.syncChat(producer.lines());
    pushChatToAll();
    ensureChatTick();
  });
  const removeStreamFeed = producer.onStream(() => widgets.notifyLive());
  producer.start();

  const sendPage = (res: ServerResponse, html: string): void => {
    res.writeHead(200, documentResponseHeaders(Buffer.byteLength(html)));
    res.end(html);
  };
  const serveDocument = (res: ServerResponse, url: URL, page: LogicalOverlayPage, html: string): void => {
    const auth = authenticateDocument({ server, url, page, dir: options.dir, guard });
    if (!auth.ok) {
      sendDocumentRefusal(res);
      return;
    }
    sendPage(res, applyPageTickets(html, auth.tickets));
  };

  // Inventory rows 1–4. `/overlay` resolves its logical page exactly as the
  // desktop route does (layer + alerts availability).
  server.registerRoute("GET", "/overlay", (_req, res, url) => {
    const page = logicalPage("/overlay", url, true) ?? "combined";
    const auth = authenticateDocument({ server, url, page, dir: options.dir, guard });
    if (!auth.ok) {
      sendDocumentRefusal(res);
      return;
    }
    const html = buildOverlayDocumentPage({
      url,
      bindings: auth.bindings,
      chatHtml: chat.html,
      alertsHtml: alerts.html,
      signer: server.overlayAuth.signer(),
      dir: options.dir,
      guard,
    });
    sendPage(res, applyPageTickets(html, auth.tickets));
  });
  server.registerRoute("GET", "/overlay/chat", (_req, res, url) => {
    serveDocument(res, url, "chat", chat.html);
  });
  server.registerRoute("GET", "/overlay/alerts", (_req, res, url) => {
    serveDocument(res, url, "alerts", alerts.html);
  });
  server.registerRoute("GET", "/overlay/tts", (_req, res, url) => {
    serveDocument(res, url, "tts", buildTtsOverlayPage(""));
  });

  // Row 5: real widget documents and package assets. The host's authorization
  // and asset discipline are the shipped code; this process has no widget
  // session producer, so documents need a doc credential minted by the layout
  // producer's pre-mint (a named limitation of the standalone process).
  server.registerPrefix("GET", "/overlay/widget/", async (req, res, url) => {
    await serveWidgetDocument(widgets, req, res, url);
  });

  // Row 6: the extracted shared handler, fed this process's own (empty) clip
  // source. A verified id is a 404, exactly the desktop behavior for an unheld
  // clip; an uncredentialed request is the shared empty 401.
  server.registerPrefix("GET", TTS_AUDIO_PREFIX, (_req, res, url) => {
    serveTtsAudioClip({ auth: server.overlayAuth, url, res, clip: () => undefined });
  });

  // Row 7: the configured TTS card image is data-dir state, so it is served for
  // real (404 when the tenant has no usable card).
  server.registerRoute("GET", "/overlay/tts-card", async (_req, res) => {
    const settings = loadTtsSettings(ttsSettingsPath(options.dir));
    const image = await readCardImage(settings.cardImagePath);
    if (!image) {
      res.writeHead(404, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": image.mime,
      "Content-Length": image.bytes.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(image.bytes);
  });

  // Rows 8–10: tenant-data static subresources.
  server.registerPrefix("GET", "/overlay/layout-media/", (_req, res, url) => {
    return serveLayoutMedia(options.dir, res, url.pathname);
  });
  server.registerRoute("GET", "/overlay/fonts", async (_req, res) => {
    const body = await fontCatalogBody(fonts);
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  });
  server.registerPrefix("GET", "/overlay/font/", async (_req, res, url) => {
    const served = await serveInstalledFont(fonts, url.pathname);
    res.writeHead(served.status, served.headers);
    res.end(served.body ?? undefined);
  });

  // Rows 11–13: held action/sound media. The action holders are real shipped
  // handlers over an empty holder, so every id is the shipped 404. Sound-timer
  // media has no engine in this process, so its prefix answers 404 too.
  new ActionClips().register(server);
  server.registerPrefix("GET", "/overlay/timer-sound/", (_req, res) => {
    res.writeHead(404, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end();
  });

  // Rows 14–15: credential-required media. Full shipped credential gate first,
  // then 404 because no redeem/shoutout engine produces bytes here.
  server.registerPrefix("GET", "/overlay/media/", (_req, res, url) => {
    if (!mediaTicketAllowed(server.overlayAuth, url)) {
      sendMediaRefusal(res);
      return;
    }
    res.writeHead(404, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end();
  });
  server.registerPrefix("GET", "/overlay/shoutout-clip/", (_req, res, url) => {
    if (!mediaTicketAllowed(server.overlayAuth, url)) {
      sendMediaRefusal(res);
      return;
    }
    res.writeHead(404, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end();
  });

  // Row 16: the shipped emote cache over this process's data dir.
  server.registerPrefix("GET", "/emote/", async (_req, res, url) => {
    await serveEmoteImage(emoteImages, res, url.pathname);
  });

  // Rows 31, 32, 34: alerts/shoutout side doors. Full shipped credential gate,
  // then 404 because the queue/effect engine is not in this process. A 204
  // without the queue would be a fake success.
  for (const pathname of ["/overlay/alerts/done", "/overlay/alerts/log", "/overlay/shoutout-clip/done"]) {
    server.registerRoute("POST", pathname, (req, res) => {
      if (!server.checkSideDoor(req, "alerts")) {
        res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      res.writeHead(404, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end();
    });
  }

  // Row 33: the alerts connection report is pure logging, so it is served by
  // the shared registration exactly as on the desktop.
  registerAlertOverlayConnection(server, options.log);

  return {
    close: () => {
      removeChatOpen();
      removeChatClose();
      removeChatFeed();
      removeStreamFeed();
      if (chatTimer) clearInterval(chatTimer);
      chatTimer = null;
      chatClients.clear();
      producer.stop();
    },
  };
}
