import { useState } from "react";
import { api } from "../api";
import type { ImportApplyResult, ImportPreview } from "../../shared/import-preview";
import { useAsyncAction } from "./useAsyncAction";

/** The desk's own filter note. Repeating it when the preview already carries it would say the same thing twice. */
const FILTERS_REPLACE_NOTE = "Applying this import replaces the current spam protection settings with the imported ones.";

/** Every section a preview can apply. Anything here means the Confirm button is worth pressing. */
export function previewHasWork(preview: ImportPreview): boolean {
  return (
    preview.commands.length > 0 ||
    preview.timers.length > 0 ||
    preview.regulars.length > 0 ||
    preview.quotes.length > 0 ||
    preview.effects.length > 0 ||
    preview.twitchRewards.length > 0 ||
    preview.filters != null
  );
}

/**
 * The preview and confirm block both import surfaces share. It shows what the
 * preview carries, names the saved items a confirm would collide with, and
 * sends `overwrite: true` only when the streamer ticks that choice.
 */
export function ImportPreviewPanel({
  preview,
  onLogin,
  onApplied,
}: {
  preview: ImportPreview;
  onLogin?: () => void;
  /** Called after a confirm that saved something, so the owner can clear its inputs. */
  onApplied?: (applied: ImportApplyResult) => void;
}) {
  const [overwrite, setOverwrite] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const { busy, error, setError, run } = useAsyncAction("Import failed.");
  const ready = previewHasWork(preview);
  const notes =
    preview.filters != null && !preview.filtersChange && !preview.notes.includes(FILTERS_REPLACE_NOTE)
      ? [...preview.notes, FILTERS_REPLACE_NOTE]
      : preview.notes;
  const collisions = [
    ...preview.collisions.commands.map((name) => `!${name}`),
    ...preview.collisions.timers.map((name) => name),
    ...preview.collisions.regulars.map((name) => name),
  ];
  // Without the replace choice, colliding commands and timers are skipped on
  // confirm. Colliding regulars are never added or replaced, so they stay
  // out of "Will be added" whichever way the box is set.
  const collidingCommands = new Set(preview.collisions.commands);
  const collidingTimers = new Set(preview.collisions.timers);
  const collidingRegulars = new Set(preview.collisions.regulars);
  const addCommands = overwrite
    ? preview.commands
    : preview.commands.filter((command) => !collidingCommands.has(command.name));
  const addTimers = overwrite
    ? preview.timers
    : preview.timers.filter((timer) => !collidingTimers.has(timer.name));
  const addRegulars = preview.regulars.filter((login) => !collidingRegulars.has(login));

  function confirm(): void {
    void run(async () => {
      setResult(null);
      const payload = overwrite ? { ...preview, overwrite: true } : { ...preview };
      const applied = await api()!.importApply(payload);
      const saved =
        applied.commandsAdded +
        applied.commandsReplaced +
        applied.timersAdded +
        applied.timersReplaced +
        applied.regularsAdded +
        applied.quotesAdded +
        applied.rewardsAdded +
        applied.rewardsFilled +
        (applied.filtersApplied ? 1 : 0);
      if (applied.error && saved === 0) {
        setError(applied.error);
        return;
      }
      setResult(importResultText(applied));
      if (applied.error) setError(applied.error);
      onApplied?.(applied);
    });
  }

  return (
    <div data-testid="import-preview">
      {preview.needsReconnect && onLogin ? (
        <button type="button" onClick={onLogin}>
          Log in again
        </button>
      ) : null}
      {notes.map((line) => (
        <p key={line} className="count">
          {line}
        </p>
      ))}
      {ready ? (
        <div data-testid="import-preview-add">
          <p className="count">Will be added</p>
          <PreviewCommands commands={addCommands} />
          <PreviewNames id="timers" names={addTimers.map((timer) => timer.name)} />
          <PreviewNames id="regulars" names={addRegulars} />
          <PreviewNames id="quotes" names={preview.quotes.map((quote) => quote.text)} />
          <PreviewEffects effects={preview.effects} />
          <PreviewNames
            id="rewards"
            names={preview.twitchRewards.map((reward) => `${reward.title}${reward.cost > 0 ? ` · ${reward.cost} pts` : ""}`)}
          />
        </div>
      ) : null}
      {preview.filters != null ? <PreviewFilters preview={preview} /> : null}
      {collisions.length > 0 ? (
        <div data-testid="import-preview-collisions">
          <p className="count">Already saved</p>
          <ul className="count">
            {collisions.map((name, index) => (
              <li key={`saved-${index}-${name}`}>{name}</li>
            ))}
          </ul>
          <label>
            <input
              type="checkbox"
              data-testid="import-overwrite"
              checked={overwrite}
              onChange={(event) => setOverwrite(event.target.checked)}
            />
            Replace the ones I already have
          </label>
        </div>
      ) : null}
      {preview.skipped.length > 0 ? (
        <div data-testid="import-skipped">
          <p className="count">Couldn't be imported</p>
          <ul className="count">
            {preview.skipped.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {ready ? (
        <div className="form-actions">
          <button type="button" className="primary" data-testid="import-confirm" disabled={busy} onClick={confirm}>
            Confirm import
          </button>
        </div>
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
      {result ? <p className="count" data-testid="import-result">{result}</p> : null}
    </div>
  );
}

/** The commands with the fields Apply will save: response, level, and cooldowns. */
function PreviewCommands({ commands }: { commands: ImportPreview["commands"] }) {
  if (commands.length === 0) return null;
  const shown = commands.slice(0, 8);
  return (
    <div data-testid="import-preview-commands">
      <p className="count">{plural(commands.length, "command")}</p>
      <ul className="count">
        {shown.map((command) => (
          <li key={`command-${command.id}-${command.name}`}>
            <strong>!{command.name}</strong>
            <span>
              {" · "}
              {command.level} · {command.cooldownSec}s cooldown
              {command.userCooldownSec > 0 ? ` · ${command.userCooldownSec}s per person` : ""}
            </span>
            <p>{command.response.trim() ? `Response: ${command.response}` : "No response yet."}</p>
            {command.keywords && command.keywords.length > 0 ? <p>Keywords: {command.keywords.join(", ")}</p> : null}
          </li>
        ))}
        {commands.length > shown.length ? <li>and {commands.length - shown.length} more</li> : null}
      </ul>
    </div>
  );
}

/** Firebot effects with the local file Apply will copy. */
function PreviewEffects({ effects }: { effects: ImportPreview["effects"] }) {
  if (effects.length === 0) return null;
  const shown = effects.slice(0, 8);
  return (
    <div data-testid="import-preview-effects">
      <p className="count">{plural(effects.length, "effect")}</p>
      <ul className="count">
        {shown.map((effect) => (
          <li key={`effect-${effect.twitchId}-${effect.title}`}>
            <strong>{effect.title}</strong>
            <p>{effect.filePath}</p>
          </li>
        ))}
        {effects.length > shown.length ? <li>and {effects.length - shown.length} more</li> : null}
      </ul>
    </div>
  );
}

/** The filter replace is its own section, naming the concrete consequences. */
function PreviewFilters({ preview }: { preview: ImportPreview }) {
  const lines =
    preview.filtersChange?.lines ??
    (preview.filters != null ? ["Spam protection settings will be replaced with the imported ones.", FILTERS_REPLACE_NOTE] : []);
  return (
    <div data-testid="import-preview-filters">
      <p className="count">Spam protection settings will be replaced</p>
      <ul className="count">
        {lines.map((line, index) => (
          <li key={`filters-${index}-${line}`}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** One section's count and the first few names. A long import stays readable. */
function PreviewNames({ id, names }: { id: string; names: readonly string[] }) {
  if (names.length === 0) return null;
  const shown = names.slice(0, 8);
  return (
    <div data-testid={`import-preview-${id}`}>
      <p className="count">{plural(names.length, id.slice(0, -1))}</p>
      <ul className="count">
        {shown.map((name, index) => (
          <li key={`${id}-${index}-${name}`}>{name}</li>
        ))}
        {names.length > shown.length ? <li>and {names.length - shown.length} more</li> : null}
      </ul>
    </div>
  );
}

/** The confirm line in the app's plain words, including the counts an import can now report. */
export function importResultText(applied: ImportApplyResult): string {
  const parts: string[] = [];
  if (applied.commandsAdded > 0) parts.push(count(applied.commandsAdded, "command", "saved"));
  if (applied.commandsReplaced > 0) parts.push(count(applied.commandsReplaced, "command", "replaced"));
  if (applied.timersAdded > 0) parts.push(count(applied.timersAdded, "timer", "saved"));
  if (applied.timersReplaced > 0) parts.push(count(applied.timersReplaced, "timer", "replaced"));
  if (applied.regularsAdded > 0) parts.push(count(applied.regularsAdded, "regular", "added"));
  if (applied.quotesAdded > 0) parts.push(count(applied.quotesAdded, "quote", "added"));
  if (applied.filtersApplied) parts.push("Spam protection applied");
  if (applied.rewardsAdded > 0) parts.push(count(applied.rewardsAdded, "redeem", "added"));
  if (applied.rewardsFilled > 0) parts.push(count(applied.rewardsFilled, "empty file", "filled"));
  if (applied.rewardsLeft > 0) parts.push(count(applied.rewardsLeft, "existing redeem", "left as they were"));
  if (applied.skipped.length > 0) parts.push(count(applied.skipped.length, "already saved item", "left as they were"));
  if (parts.length === 0) return "Nothing new to save. Existing items were left as they are.";
  return `${parts.join(". ")}.`;
}

function count(amount: number, noun: string, verb: string): string {
  return `${amount} ${plural(amount, noun)} ${verb}`;
}

function plural(amount: number, noun: string): string {
  return amount === 1 ? noun : `${noun}s`;
}
