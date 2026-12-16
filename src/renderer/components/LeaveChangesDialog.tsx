import { useId } from "react";
import { Modal } from "./Modal";

/** Save, Discard, or stay. Used when a dirty page is about to be left. */
export function LeaveChangesDialog({
  saving,
  error,
  onSave,
  onDiscard,
  onCancel,
}: {
  saving: boolean;
  error: string | null;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  return (
    <Modal labelledBy={titleId} testId="leave-changes" onClose={saving ? undefined : onCancel}>
      <h2 id={titleId}>Save changes before leaving?</h2>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div className="form-actions">
        <button type="button" className="ghost" data-testid="leave-cancel" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="ghost" data-testid="leave-discard" disabled={saving} onClick={onDiscard}>
          Discard
        </button>
        <button type="button" className="primary" data-testid="leave-save" disabled={saving} onClick={onSave}>
          Save
        </button>
      </div>
    </Modal>
  );
}
