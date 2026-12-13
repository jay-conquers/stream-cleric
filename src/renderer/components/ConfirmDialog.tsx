import { useId } from "react";
import { Modal } from "./Modal";

/**
 * The desk's in-app replacement for `window.confirm`: a Modal with a plain
 * question and two buttons. Destructive confirms pass `danger` so the
 * confirm button carries the danger style; Escape and Cancel both mean no.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel = "Cancel",
  danger = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} onClose={onCancel}>
      <h2 id={titleId}>{title}</h2>
      {message ? <p>{message}</p> : null}
      <div className="form-actions">
        <button type="button" className="ghost" onClick={onCancel}>
          {cancelLabel}
        </button>
        <button type="button" className={danger ? "danger" : "primary"} data-testid="confirm-dialog-confirm" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
