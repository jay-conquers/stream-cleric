import { useEffect, useState } from "react";
import { api } from "../api";
import {
  defaultMcpGrants,
  defaultMcpOptOut,
  filterMcpAudit,
  MCP_ACT_WARNING,
  type McpAuditView,
  type McpPublicState,
} from "../../shared/mcp";
import { CheckRow } from "./CheckRow";
import { useAsyncAction } from "./useAsyncAction";

const EMPTY: McpPublicState = { enabled: false, tokens: [] };

/**
 * Assistants: the switch, a token, the category grants, the opt-out, and the audit list.
 * A row of that list opens to show the call's full detail, and the whole list exports to a file.
 * The secret is shown once. Grants and the opt-out are written here, not by editing the file.
 */
export function McpSettings({ overlayPort }: { overlayPort: number }) {
  const [state, setState] = useState<McpPublicState>(EMPTY);
  const [audit, setAudit] = useState<McpAuditView[]>([]);
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState("");
  const { busy, error, run } = useAsyncAction("Could not update the assistant token.");
  const [tokenFilter, setTokenFilter] = useState("");
  const [toolFilter, setToolFilter] = useState("");
  const [outcomeFilter, setOutcomeFilter] = useState("");
  const [sessionFilter, setSessionFilter] = useState("");
  const [openRows, setOpenRows] = useState<readonly number[]>([]);
  const port = Number.isInteger(overlayPort) && overlayPort > 0 ? overlayPort : 4777;

  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let gone = false;
    void bridge.mcpState().then((next) => {
      if (!gone) setState(next);
    }).catch(() => undefined);
    void bridge.mcpAudit().then((rows) => {
      if (!gone) setAudit(rows);
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);

  // Each row carries its place in the unfiltered list, so a row that is open stays open while the filters change.
  const shown = filterMcpAudit(audit.map((entry, index) => ({ ...entry, index })), {
    label: tokenFilter,
    tool: toolFilter,
    result: outcomeFilter,
    session: sessionFilter,
  });
  const tokenNames = unique(audit.map((entry) => entry.label));
  const toolNames = unique(audit.map((entry) => entry.tool));
  const sessions = unique(audit.flatMap((entry) => (entry.session ? [entry.session] : [])));
  // A live token is a working credential even when the mode switch is off, so
  // any token keeps the surface open. Only "off and no tokens" demotes it.
  const inUse = state.enabled || state.tokens.length > 0;

  const content = (
    <>
      <p className="count">
        Let an app on this computer read the stream. Nothing works until you turn this on.
      </p>
      {state.enabled ? (
        <p className="count">
          Address <code>http://127.0.0.1:{port}/mcp</code>
        </p>
      ) : null}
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
        Name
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
        <ul className="scope-list mcp-tokens" data-testid="settings-mcp-tokens">
          {state.tokens.map((token) => {
            const grants = token.grants ?? defaultMcpGrants();
            const optOut = token.optOut ?? defaultMcpOptOut();
            return (
              <li key={token.id} className="mcp-token">
                <div className="mcp-token-head">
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
                </div>
                <CheckRow
                  id={`settings-mcp-act-${token.id}`}
                  checked={optOut.actWithoutAsking}
                  disabled={busy}
                  onChange={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetOptOut(token.id, { actWithoutAsking: checked }));
                    });
                  }}
                >
                  Act without asking
                </CheckRow>
                <p className="count" data-testid={`settings-mcp-warning-${token.id}`}>{MCP_ACT_WARNING}</p>
                <CheckRow
                  id={`settings-mcp-ask-${token.id}`}
                  checked={grants.ask}
                  disabled={busy}
                  onChange={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetGrants(token.id, { ask: checked }));
                    });
                  }}
                >
                  Answer Ask questions
                </CheckRow>
                <p className="count">Answer Ask questions only.</p>
                <CategoryGrant
                  id={token.id}
                  name="moderation"
                  title="Moderate chat"
                  detail="Delete, time out, ban, or unban a chat message."
                  granted={grants.moderation}
                  skip={optOut.moderation}
                  busy={busy}
                  onGrant={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetGrants(token.id, { moderation: checked }));
                    });
                  }}
                  onSkip={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetOptOut(token.id, { moderation: checked }));
                    });
                  }}
                />
                <CategoryGrant
                  id={token.id}
                  name="channel"
                  title="Edit the stream"
                  detail="Edit the stream title."
                  granted={grants.channel}
                  skip={optOut.channel}
                  busy={busy}
                  onGrant={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetGrants(token.id, { channel: checked }));
                    });
                  }}
                  onSkip={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetOptOut(token.id, { channel: checked }));
                    });
                  }}
                />
                <CategoryGrant
                  id={token.id}
                  name="deletes"
                  title="Delete saved items"
                  detail="Delete a redeem, a bot command, or a bot timer."
                  granted={grants.deletes}
                  skip={optOut.deletes}
                  busy={busy}
                  onGrant={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetGrants(token.id, { deletes: checked }));
                    });
                  }}
                  onSkip={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetOptOut(token.id, { deletes: checked }));
                    });
                  }}
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="count">No tokens yet.</p>
      )}
      <div className="mcp-audit" data-testid="settings-mcp-audit">
        <h4>Recent assistant actions</h4>
        <div className="mcp-audit-filters">
          <label htmlFor="settings-mcp-audit-token">
            Token
            <select
              id="settings-mcp-audit-token"
              data-testid="settings-mcp-audit-token"
              value={tokenFilter}
              onChange={(event) => setTokenFilter(event.target.value)}
            >
              <option value="">All tokens</option>
              {tokenNames.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label htmlFor="settings-mcp-audit-tool">
            Tool
            <select
              id="settings-mcp-audit-tool"
              data-testid="settings-mcp-audit-tool"
              value={toolFilter}
              onChange={(event) => setToolFilter(event.target.value)}
            >
              <option value="">All actions</option>
              {toolNames.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label htmlFor="settings-mcp-audit-outcome">
            Outcome
            <select
              id="settings-mcp-audit-outcome"
              data-testid="settings-mcp-audit-outcome"
              value={outcomeFilter}
              onChange={(event) => setOutcomeFilter(event.target.value)}
            >
              <option value="">All outcomes</option>
              <option value="ok">ok</option>
              <option value="error">error</option>
              <option value="denied">denied</option>
              <option value="timed out">timed out</option>
            </select>
          </label>
          <label htmlFor="settings-mcp-audit-session">
            Session
            <select
              id="settings-mcp-audit-session"
              data-testid="settings-mcp-audit-session"
              value={sessionFilter}
              onChange={(event) => setSessionFilter(event.target.value)}
            >
              <option value="">All sessions</option>
              {sessions.map((id) => (
                <option key={id} value={id}>
                  {sessionLabel(audit.find((entry) => entry.session === id)?.label ?? "", id)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {shown.length > 0 ? (
          <ul className="scope-list">
            {shown.map((entry) => {
              const open = openRows.includes(entry.index);
              return (
                <li key={`${entry.at}-${entry.tool}-${entry.index}`} data-testid="settings-mcp-audit-row">
                  <span>{entry.label}</span>
                  <span>{entry.tool}</span>
                  <span>{entry.result}</span>
                  <span>{entry.summary}</span>
                  <button
                    type="button"
                    className="ghost"
                    data-testid="settings-mcp-audit-detail-toggle"
                    aria-expanded={open}
                    onClick={() => {
                      setOpenRows(open ? openRows.filter((index) => index !== entry.index) : [...openRows, entry.index]);
                    }}
                  >
                    {open ? "Hide detail" : "Show detail"}
                  </button>
                  {open ? <AuditDetail entry={entry} /> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="count">{audit.length === 0 ? "No assistant actions yet." : "Nothing matches these filters."}</p>
        )}
        <div className="mcp-audit-actions">
          <button
            type="button"
            className="ghost"
            data-testid="settings-mcp-audit-export"
            disabled={busy || audit.length === 0}
            onClick={() => {
              void run(async () => {
                const bridge = api();
                if (!bridge) return;
                await bridge.mcpAuditExport();
              });
            }}
          >
            Export
          </button>
          <button
            type="button"
            className="ghost"
            data-testid="settings-mcp-audit-clear"
            disabled={busy || audit.length === 0}
            onClick={() => {
              void run(async () => {
                const bridge = api();
                if (!bridge) return;
                setAudit(await bridge.mcpAuditClear());
              });
            }}
          >
            Clear
          </button>
        </div>
      </div>
      {error ? <p className="count">{error}</p> : null}
    </>
  );

  return (
    <div className="settings-block" data-testid="settings-mcp">
      {inUse ? content : (
        <details className="more-disclosure" data-testid="mcp-advanced">
          <summary>Advanced — Assistants (Developer)</summary>
          {content}
        </details>
      )}
    </div>
  );
}

function CategoryGrant({
  id,
  name,
  title,
  detail,
  granted,
  skip,
  busy,
  onGrant,
  onSkip,
}: {
  id: string;
  name: "moderation" | "channel" | "deletes";
  title: string;
  detail: string;
  granted: boolean;
  skip: boolean;
  busy: boolean;
  onGrant: (checked: boolean) => void;
  onSkip: (checked: boolean) => void;
}) {
  return (
    <div className="mcp-grant">
      <CheckRow
        id={`settings-mcp-grant-${name}-${id}`}
        checked={granted}
        disabled={busy}
        onChange={onGrant}
      >
        {title}
      </CheckRow>
      <p className="count">{detail}</p>
      <CheckRow
        id={`settings-mcp-skip-${name}-${id}`}
        checked={skip}
        disabled={busy}
        onChange={onSkip}
      >
        Don't ask for this
      </CheckRow>
    </div>
  );
}

/** Everything the list line leaves out. A field is shown only when the entry has it, as the export shows it. */
function AuditDetail({ entry }: { entry: McpAuditView }) {
  const parts: { name: string; text: string }[] = [];
  if (entry.session !== undefined) parts.push({ name: "Session", text: entry.session });
  if (entry.args !== undefined) parts.push({ name: "Args", text: prettyText(entry.args) });
  if (entry.error !== undefined) parts.push({ name: "Error", text: entry.error });
  if (entry.before !== undefined) parts.push({ name: "Before", text: prettyText(entry.before) });
  if (entry.after !== undefined) parts.push({ name: "After", text: prettyText(entry.after) });
  if (parts.length === 0) parts.push({ name: "Detail", text: "Nothing was recorded for this entry beyond its list line." });
  return (
    <div className="mcp-audit-detail" data-testid="settings-mcp-audit-detail">
      {parts.map((part) => (
        <div key={part.name}>
          <span>{part.name}</span>
          <pre>{part.text}</pre>
        </div>
      ))}
    </div>
  );
}

function prettyText(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? String(value);
}

/** A session id is long. The token's name and the id's first eight characters tell two apart on screen. */
function sessionLabel(label: string, id: string): string {
  const short = id.length > 12 ? `${id.slice(0, 8)}…` : id;
  return label ? `${label} — ${short}` : short;
}

function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}
