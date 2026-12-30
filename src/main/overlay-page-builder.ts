import type { ConfigGuard } from "../shared/config-guard";
import { layoutMessage, resolveLayout } from "../shared/overlay-layout";
import {
  mintChatDocumentTicket,
  mintLegacyChatDocumentTicket,
  type LogicalOverlayPage,
} from "./overlay-documents";
import { readOverlayLayout } from "./overlay-layout";
import type { TicketBindings, TicketSigner } from "./overlay-tickets";
import { buildCombinedOverlay, buildLayoutShell, overlayLayer } from "./redeems/combined-overlay";
import { readInstalledPackageIds } from "./widget-packages";

/**
 * Build one overlay document's HTML (Phase 3 F1). Extracted from the chat
 * stage's private `overlayPage` so the desktop runtime and the standalone
 * hosted overlay process build `/overlay` and the layout shell through the same
 * shipped builders and the same layout resolution. Authentication stays with
 * the caller (`authenticateDocument`); this function only builds the page the
 * verified bindings select.
 */
export function buildOverlayDocumentPage(input: {
  url: URL;
  page: LogicalOverlayPage;
  bindings: TicketBindings;
  chatHtml: string;
  alertsHtml: string;
  signer: TicketSigner;
  dir: string;
  guard?: ConfigGuard;
}): string {
  const layer = overlayLayer(input.page === "combined" ? null : input.page);
  const preset = input.bindings.preset ?? input.url.searchParams.get("preset") ?? "";
  const editor = input.bindings.ed === 1;
  const legacyChatDoc = mintLegacyChatDocumentTicket(input.signer, preset, editor);
  const legacy = buildCombinedOverlay({
    alertsHtml: input.alertsHtml,
    chatHtml: input.chatHtml,
    layer,
    preset,
    chatDocTicket: legacyChatDoc,
  });
  if (layer !== "both" || !input.alertsHtml) return legacy;

  const loaded = readOverlayLayout(input.dir, input.guard);
  if (loaded.status !== "ready") return legacy;
  const requested = input.bindings.layout ?? input.url.searchParams.get("layout")?.trim() ?? "";
  const layoutId = requested
    ? (resolveLayout(loaded.file, requested) ? requested : loaded.file.scenes.defaultLayoutId)
    : loaded.file.activeId;
  const message = layoutMessage(loaded.file, layoutId, { installedPackageIds: readInstalledPackageIds(input.dir) });
  if (!message) return legacy;
  const chatDoc = mintChatDocumentTicket(input.signer, message.layout, editor);
  return buildLayoutShell({ alertsHtml: input.alertsHtml, message, editor, chatDocTicket: chatDoc });
}
