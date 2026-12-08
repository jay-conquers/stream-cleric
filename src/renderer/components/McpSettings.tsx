import { useEffect, useState } from "react";
import { api } from "../api";
import type { McpPublicState } from "../../shared/mcp";
import { CheckRow } from "./CheckRow";

const EMPTY: McpPublicState = { enabled: false, tokens: [] };

/**
 * Master switch, a label, Generate, the one-time secret, and Revoke.
 * Category grants and the opt-out are not on this screen yet.
 */
export function McpSettings({ overlayPort }: { overlayPort: number }) {
  const [state, setState] = useState<McpPublicState>(EMPTY);
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const port = Number.isInteger(overlayPort) && overlayPort > 0 ? overlayPort : 4777;

  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let gone = false;
    void bridge.mcpState().then((next) => {
      if (!gone) setState(next);
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);

  async function run(task: () => Promise<void>): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the assistant token.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-block" data-testid="settings-mcp">
      <p className="count">
        An assistant on this computer can read the stream at http://127.0.0.1:{port}/mcp. Nothing answers that path until this is on. The token is shown once and stored only as a hash.
      </p>
      <CheckRow
        id="settings-mcp-enabled"
        setting="mcp.enabled"
        checked={state.enabled}
        disabled={busy}
        onChange={(checked) => {
          void run(async () => {
            const bridge = api();
            if (!bridge) return;
            setState(await bridge.mcpSetEnabled(checked));
          });
        }}
      >
        Allow an assistant on this computer
      </CheckRow>
      <label htmlFor="settings-mcp-label">
        Label
        <input
          id="settings-mcp-label"
          data-testid="settings-mcp-label"
          value={label}
          spellCheck={false}
          autoCapitalize="off"
          placeholder="Cursor"
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          onChange={(event) => setLabel(event.target.value)}
        />
      </label>
      <button
        type="button"
        className="ghost"
        data-testid="settings-mcp-generate"
        disabled={busy}
        onClick={() => {
          void run(async () => {
            const bridge = api();
            if (!bridge) return;
            const next = await bridge.mcpGenerate(label);
            setState(next.state);
            setSecret(next.secret);
            setLabel("");
          });
        }}
      >
        Generate token
      </button>
      {secret ? (
        <div data-testid="settings-mcp-reveal">
          <p className="count">Copy this token now. It will not be shown again.</p>
          <input
            id="settings-mcp-secret"
            data-testid="settings-mcp-secret"
            readOnly
            spellCheck={false}
            value={secret}
            aria-label="Assistant token"
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
          <button
            type="button"
            className="ghost"
            data-testid="settings-mcp-done"
            onClick={() => setSecret("")}
          >
            Done
          </button>
        </div>
      ) : null}
      {state.tokens.length > 0 ? (
        <ul className="scope-list" data-testid="settings-mcp-tokens">
          {state.tokens.map((token) => (
            <li key={token.id}>
              <span>{token.label}</span>
              <button
                type="button"
                className="ghost"
                data-testid={`settings-mcp-revoke-${token.id}`}
                disabled={busy}
                onClick={() => {
                  void run(async () => {
                    const bridge = api();
                    if (!bridge) return;
                    setState(await bridge.mcpRevoke(token.id));
                  });
                }}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="count">No tokens yet.</p>
      )}
      {error ? <p className="count">{error}</p> : null}
    </div>
  );
}
