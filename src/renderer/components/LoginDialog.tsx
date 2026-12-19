import { useState } from "react";
import { brand } from "../../shared/brand";
import type { LoginPrompt } from "../../shared/types";
import { openExternalOrFallback } from "../external-open";
import { Modal } from "./Modal";

export function LoginDialog({
  login,
  onOpen,
  onCancel,
}: {
  login: LoginPrompt;
  onOpen: () => Promise<void>;
  onCancel: () => void;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const grouped = login.userCode.length === 8 ? `${login.userCode.slice(0, 4)}-${login.userCode.slice(4)}` : login.userCode;
  return (
    <Modal labelledBy="login-title" testId="login-dialog" onClose={onCancel}>
      <h2 id="login-title">Approve {brand.displayName} on Twitch</h2>
      <p>In the browser, confirm this code. It expires on its own if you wait.</p>
      <p className="device-code">{grouped}</p>
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          onClick={() => {
            void openExternalOrFallback(onOpen, login.verificationUri).then(setFailedUrl);
          }}
        >
          Open Twitch
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {failedUrl ? (
        <p className="form-error" data-testid="login-open-fallback" role="status">
          A browser could not be opened. Copy this address into one: <code>{failedUrl}</code>
        </p>
      ) : null}
      <p className="count">Waiting for approval…</p>
    </Modal>
  );
}
