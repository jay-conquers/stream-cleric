/**
 * The one-time migration notice for keyed overlay URLs (SA-4, design §12).
 *
 * Enforcement is a hard break: an overlay source pasted before the key existed
 * now shows the §4 explanation page instead of the stream. Streamers who upgrade
 * get told once, in the app, where the current URL lives.
 *
 * The gate is a persisted dismissal flag that every pre-SA install lacks, so the
 * notice reaches exactly the audience whose sources changed under them. Dismissing
 * writes the flag; the notice never returns.
 */

export interface OverlayNoticeSettings {
  /** True once the streamer has dismissed the migration notice. */
  dismissed: boolean;
}

export function defaultOverlayNotice(): OverlayNoticeSettings {
  return { dismissed: false };
}

/** Read the flag off a settings file. A missing or unreadable value means "not dismissed". */
export function overlayNoticeFrom(value: unknown, current: OverlayNoticeSettings = defaultOverlayNotice()): OverlayNoticeSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return current;
  const row = value as { dismissed?: unknown };
  if (typeof row.dismissed === "boolean") return { dismissed: row.dismissed };
  return current;
}

/** The notice shows until it is dismissed. */
export function overlayNoticeVisible(settings: { overlayNotice?: OverlayNoticeSettings }): boolean {
  return settings.overlayNotice?.dismissed !== true;
}

/** Plain words, no jargon: what changed, what they will see, where the URL is. */
export const OVERLAY_NOTICE_TEXT =
  "Overlay sources use a private keyed URL now, so only your Stream Cleric can control them. " +
  "Sources already in OBS show a short explanation page until you paste the current URL. " +
  "It is in Settings, Integrations, under Overlay key.";
