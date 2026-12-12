import { useRef, useState } from "react";
import { allows, api } from "../api";
import type { AskImportView } from "../../shared/ask-desk";

/**
 * One-time copy of an old answer config into Ask.
 * The preview names hooks to turn off and never includes the old key.
 */
export function AskImportPanel() {
  const [imported, setImported] = useState<AskImportView | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const configFile = useRef("");
  const personaFile = useRef("");

  async function run(task: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That import did not finish.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="more-disclosure" data-testid="ask-import">
      <summary>Import answers</summary>
      <p className="count">
        Open the old config once. Accept copies the profile into Ask and leaves the other program alone. Turn off the chat hook it names.
      </p>
      {allows(api()?.capabilities, "filePicker") && (
        <div className="row">
          <button type="button" className="ghost" data-testid="ask-import-persona" disabled={busy} onClick={() => {
            void run(async () => {
              const bridge = api();
              if (!bridge) return;
              const text = await bridge.askPick();
              if (text === null) return;
              personaFile.current = text;
              if (!configFile.current) return;
              setImported(await bridge.askImportPreview(configFile.current, text));
            });
          }}>
            Open persona file
          </button>
          <button type="button" className="ghost" data-testid="ask-import-config" disabled={busy} onClick={() => {
            void run(async () => {
              const bridge = api();
              if (!bridge) return;
              const text = await bridge.askPick();
              if (!text) return;
              configFile.current = text;
              setImported(await bridge.askImportPreview(text, personaFile.current));
            });
          }}>
            Open config file
          </button>
        </div>
      )}
      {imported && (
        <div data-testid="ask-import-preview">
          {imported.found ? <p>Command !{imported.command}</p> : <p>That file has no askjeeves section.</p>}
          {imported.unknownKeys.length > 0 && <p>Unrecognized keys: {imported.unknownKeys.join(", ")}</p>}
          {imported.optInWasOn && <p>The old file had logs or chat capture on. They stay off until you turn them on here.</p>}
          {imported.secretPresent && <p>A key was found. Accept stores it privately.</p>}
          {imported.personaFile && <p>Persona file named in the config: {imported.personaFile}</p>}
          {imported.hooks.map((name) => (
            <p key={name} data-testid="ask-import-hooks">
              Turn off the chat hook "{name}" for !{imported.hookCommand}. This page leaves that hook and the other program as they are.
            </p>
          ))}
          {imported.actions.map((name) => (
            <p key={name}>An action rule named {name} uses this command too.</p>
          ))}
          <button type="button" data-testid="ask-import-accept" disabled={busy || !imported.found} onClick={() => {
            void run(async () => {
              const bridge = api();
              if (!bridge) return;
              const next = await bridge.askImportAccept();
              configFile.current = "";
              personaFile.current = "";
              setImported(null);
              const created = next.profiles.at(-1);
              setNote(created ? `Imported !${created.profile.command}. Open Ask to use it.` : "Imported.");
            });
          }}>
            Accept
          </button>
          <button type="button" className="ghost" data-testid="ask-import-discard" disabled={busy} onClick={() => {
            void run(async () => {
              const bridge = api();
              if (!bridge) return;
              configFile.current = "";
              personaFile.current = "";
              setImported(null);
              setNote("");
              await bridge.askImportDiscard();
            });
          }}>
            Discard
          </button>
        </div>
      )}
      {note ? <p className="count">{note}</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
    </details>
  );
}
