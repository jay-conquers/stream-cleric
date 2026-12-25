import { api } from "../api";
import { useState } from "react";
import type { ImportPreview } from "../../shared/import-preview";
import { AskImportPanel } from "./AskImportPanel";
import { ImportPreviewPanel } from "./ImportPreviewPanel";
import { useAsyncAction } from "./useAsyncAction";

export function ImportPanel({ twitchOn, onLogin }: { twitchOn: boolean; onLogin: () => void }) {
  const [jsonText, setJsonText] = useState("");
  const [token, setToken] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const { busy, error, run: runAction } = useAsyncAction("Import failed.");

  // The shared busy/error wrapper, plus this panel's own rule that a new
  // run clears the previous preview.
  async function run(work: () => Promise<void>): Promise<void> {
    await runAction(async () => {
      setPreview(null);
      await work();
    });
  }

  return (
    <div className="settings-block" data-testid="import-panel">
      <h4>Import</h4>
      <p className="count">Nothing is saved until you confirm.</p>
      <details className="more-disclosure">
        <summary>A file I exported</summary>
      <p className="count">
        Twitch channel point rewards can be read with the login on this desk. Twitch does not include sound or video files. YouTube memberships and Super Chat are live events, not a command or reward list. A JSON export from another bot can be read by the JSON importer.
      </p>
      <label>
        Exported JSON
        <textarea
          value={jsonText}
          spellCheck={false}
          data-testid="import-json"
          onChange={(event) => setJsonText(event.target.value)}
          placeholder='{"commands":[{"name":"so","response":"Go see {user}"}]}'
        />
      </label>
      <div className="form-actions">
        <button
          type="button"
          className="ghost"
          disabled={busy || !jsonText.trim()}
          onClick={() => {
            const text = jsonText;
            void run(async () => {
              setPreview(await api()!.importPreview(text));
            });
          }}
        >
          Preview JSON
        </button>
      </div>
      </details>
      <details className="more-disclosure">
        <summary>Nightbot or StreamElements</summary>
      <label>
        One-time token
        <input
          type="password"
          value={token}
          autoComplete="off"
          spellCheck={false}
          data-testid="import-token"
          onChange={(event) => setToken(event.target.value)}
        />
      </label>
      <p className="form-note">
        Used once to read commands, timers, regulars, and spam protection. It is not saved and is not shown again. Stream Cleric only reads — it never posts, edits, or deletes anything in Nightbot or StreamElements. Nightbot does not offer a read-only permission, so its token can do more than Stream Cleric uses.
      </p>
      <div className="form-actions">
        <button
          type="button"
          className="ghost"
          disabled={busy || !token.trim()}
          onClick={() => {
            const secret = token;
            setToken("");
            void run(async () => {
              setPreview(await api()!.importAccount(secret));
            });
          }}
        >
          Read from account
        </button>
        {twitchOn ? (
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => {
              void run(async () => {
                setPreview(await api()!.importTwitchPreview());
              });
            }}
          >
            Read Twitch channel rewards
          </button>
        ) : null}
      </div>
      </details>
      {preview ? (
        <ImportPreviewPanel
          preview={preview}
          onLogin={onLogin}
          onApplied={() => {
            setJsonText("");
          }}
        />
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
      <details className="more-disclosure" data-testid="older-setup">
        <summary>From an older setup</summary>
        <AskImportPanel />
      </details>
    </div>
  );
}
