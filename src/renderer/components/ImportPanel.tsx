import { api } from "../api";
import { useState } from "react";
import type { ImportApplyResult, ImportPreview } from "../../shared/import-preview";
import { AskImportPanel } from "./AskImportPanel";
import { useAsyncAction } from "./useAsyncAction";

export function ImportPanel({ twitchOn, onLogin }: { twitchOn: boolean; onLogin: () => void }) {
  const [jsonText, setJsonText] = useState("");
  const [token, setToken] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const { busy, error, setError, run: runAction } = useAsyncAction("Import failed.");
  const ready = preview ? preview.commands.length + preview.timers.length + preview.effects.length + preview.twitchRewards.length : 0;

  // The shared busy/error wrapper, plus this panel's own rule that a new
  // run clears the previous run's result line.
  async function run(work: () => Promise<void>): Promise<void> {
    await runAction(async () => {
      setResult(null);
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
        Twitch channel point rewards can be read with the login on this desk. Twitch does not include sound or video files. YouTube memberships and Super Chat, Kick, Streamlabs, Fossabot, and Moobot have no import here.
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
      {preview ? <ImportPreviewList preview={preview} onLogin={onLogin} /> : null}
      {ready > 0 ? (
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => {
            const current = preview;
            if (!current) return;
            void run(async () => {
              const applied = await api()!.importApply(current);
              const saved = applied.commandsAdded + applied.timersAdded + applied.rewardsAdded + applied.rewardsFilled;
              if (applied.error && saved === 0) {
                setError(applied.error);
                return;
              }
              setResult(resultText(applied));
              if (applied.error) setError(applied.error);
              setPreview(null);
              setJsonText("");
            });
          }}
        >
          Confirm import
        </button>
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
      {result ? <p className="count">{result}</p> : null}
      <details className="more-disclosure" data-testid="older-setup">
        <summary>From an older setup</summary>
        <AskImportPanel />
      </details>
    </div>
  );
}

function ImportPreviewList({ preview, onLogin }: { preview: ImportPreview; onLogin: () => void }) {
  return (
    <div data-testid="import-preview">
      {preview.needsReconnect ? (
        <button type="button" onClick={onLogin}>
          Log in again
        </button>
      ) : null}
      {preview.notes.map((line) => (
        <p key={line} className="count">
          {line}
        </p>
      ))}
      {preview.commands.length > 0 ? <p className="count">{preview.commands.length} commands</p> : null}
      <ul className="count">
        {preview.commands.slice(0, 8).map((command, index) => (
          <li key={`c-${index}-${command.name}`}>!{command.name}</li>
        ))}
        {preview.timers.slice(0, 8).map((timer, index) => (
          <li key={`t-${index}-${timer.name}`}>{timer.name}</li>
        ))}
        {preview.effects.slice(0, 8).map((effect, index) => (
          <li key={`e-${index}-${effect.title}`}>{effect.title}</li>
        ))}
        {preview.twitchRewards.slice(0, 8).map((reward, index) => (
          <li key={`w-${index}-${reward.id}`}>
            {reward.title}
            {reward.cost > 0 ? ` · ${reward.cost} pts` : ""}
          </li>
        ))}
      </ul>
      {preview.skipped.length > 0 ? (
        <ul className="count" data-testid="import-skipped">
          {preview.skipped.slice(0, 8).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function resultText(applied: ImportApplyResult): string {
  const parts: string[] = [];
  if (applied.commandsAdded > 0) parts.push(count(applied.commandsAdded, "command", "saved"));
  if (applied.timersAdded > 0) parts.push(count(applied.timersAdded, "timer", "saved"));
  if (applied.rewardsAdded > 0) parts.push(count(applied.rewardsAdded, "redeem", "added"));
  if (applied.rewardsFilled > 0) parts.push(count(applied.rewardsFilled, "empty file", "filled"));
  if (applied.rewardsLeft > 0) parts.push(count(applied.rewardsLeft, "existing redeem", "left as they were"));
  if (applied.skipped.length > 0) parts.push(count(applied.skipped.length, "already saved item", "left as they were"));
  if (parts.length === 0) return "Nothing new to save. Existing items were left as they are.";
  return `${parts.join(". ")}.`;
}

function count(amount: number, noun: string, verb: string): string {
  const plural = amount === 1 ? noun : `${noun}s`;
  return `${amount} ${plural} ${verb}`;
}
