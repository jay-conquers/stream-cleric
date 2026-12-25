import { OVERLAY_NOTICE_TEXT } from "../../shared/overlay-notice";

/**
 * The one-time notice that overlay sources now need the keyed URL (SA-4).
 *
 * Shown until it is dismissed, exactly like the speech set-up banner: a plain
 * desk banner with the change, where the current URL lives, and two ways out —
 * go to the setting, or dismiss. Dismissal persists in settings, so the notice
 * never returns.
 */
export function OverlayKeyNotice({
  onOpenSettings,
  onDismiss,
}: {
  onOpenSettings: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="banner" data-testid="overlay-key-notice">
      <p>{OVERLAY_NOTICE_TEXT}</p>
      <button type="button" data-testid="overlay-key-notice-open" onClick={onOpenSettings}>
        Open Settings
      </button>
      <button type="button" data-testid="overlay-key-notice-dismiss" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}
