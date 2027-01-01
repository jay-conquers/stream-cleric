import { useEffect, useState } from "react";
import { api } from "../api";
import {
  defaultMcpGrants,
  defaultMcpOptOut,
  filterMcpAudit,
  MCP_ACT_WARNING,
  MCP_CATEGORIES,
  type McpAuditView,
  type McpPublicState,
  type McpPublicToken,
} from "../../shared/mcp";
import { mcpClientConfigJson } from "../../shared/mcp-client-config";
import { CheckRow } from "./CheckRow";
import { useAsyncAction } from "./useAsyncAction";

const EMPTY: McpPublicState = { enabled: false, tokens: [] };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The expiry choices, in the order the control lists them. Never is no expiry; a duration is counted from now. */
const EXPIRY_CHOICES = [
  { value: "never", label: "Never", ms: null },
  { value: "7", label: "7 days", ms: 7 * DAY_MS },
  { value: "30", label: "30 days", ms: 30 * DAY_MS },
  { value: "90", label: "90 days", ms: 90 * DAY_MS },
];

/** The choice a control shows for an expiry: Never with none, the shortest listed window the time left still fits, or Expired. */
function expiryChoice(expiresAt: number | null, now: number): string {
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= 0) return "never";
  if (expiresAt <= now) return "expired";
  // The longest window listed stands in for a time left beyond all of them, which only a hand-edited file has.
  return EXPIRY_CHOICES.find((choice) => choice.ms !== null && expiresAt - now <= choice.ms)?.value
    ?? EXPIRY_CHOICES[EXPIRY_CHOICES.length - 1].value;
}

/** The choice's duration from now, or null for Never. */
function expiryDuration(choice: string): number | null {
  return EXPIRY_CHOICES.find((entry) => entry.value === choice)?.ms ?? null;
}

/**
 * Assistants: the switch, a token, the category grants, the opt-out, and the audit list.
 * A row of that list opens to show the call's full detail, and the whole list exports to a file.
 * The secret is shown once. Grants and the opt-out are written here, not by editing the file.
 * Every category comes from the shared list, so a category added there gets its checkbox here.
 */
export function McpSettings({ overlayPort }: { overlayPort: number }) {
  const [state, setState] = useState<McpPublicState>(EMPTY);
  const [audit, setAudit] = useState<McpAuditView[]>([]);
  const [label, setLabel] = useState("");
  const [newExpiry, setNewExpiry] = useState("never");
  const [secret, setSecret] = useState("");
  // The name of the token the reveal is showing. It is what the reveal says was
  // made, and it goes when Done dismisses the reveal.
  const [createdLabel, setCreatedLabel] = useState("");
  const [copiedConfig, setCopiedConfig] = useState(false);
  const [clientInfo, setClientInfo] = useState<{ port: number; shimPath: string } | null>(null);
  const { busy, error, run } = useAsyncAction("Could not update the assistant token.");
  const [tokenFilter, setTokenFilter] = useState("");
  const [toolFilter, setToolFilter] = useState("");
  const [outcomeFilter, setOutcomeFilter] = useState("");
  const [sessionFilter, setSessionFilter] = useState("");
  const [openRows, setOpenRows] = useState<readonly number[]>([]);
  // The clock the token rows measure an expiry against. It is set once when the screen mounts and is then
  // moved once a minute by an effect, so a render never reads the clock itself and a token that expires
  // while this screen is open then reads as expired.
  const [now, setNow] = useState(() => Date.now());
  const port = Number.isInteger(overlayPort) && overlayPort > 0 ? overlayPort : 4777;

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, []);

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

  // The copy uses the port the server actually bound. Re-read it when the
  // Settings port changes, so the copied entry follows a restart on a new port.
  useEffect(() => {
    const bridge = api();
    if (!bridge || typeof bridge.mcpClientInfo !== "function") return;
    let gone = false;
    void bridge.mcpClientInfo().then((next) => {
      if (!gone) setClientInfo(next);
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [overlayPort]);

  // Each row carries its place in the unfiltered list, so a row that is open stays open while the filters change.
  const shown = filterMcpAudit(audit.map((entry, index) => ({ ...entry, index })), {
    label: tokenFilter,
    tool: toolFilter,
    result: outcomeFilter,
    session: sessionFilter,
  });
  // A token is filterable from the moment it exists, not only after its first
  // action. Labels that appear only in the audit (a since-revoked token) stay
  // selectable too. Saved tokens come first so a fresh one is easy to find.
  const tokenNames = unique([...state.tokens.map((token) => token.label), ...audit.map((entry) => entry.label)]);
  const toolNames = unique(audit.map((entry) => entry.tool));
  const sessions = unique(audit.flatMap((entry) => (entry.session ? [entry.session] : [])));
  // A live token is a working credential even when the mode switch is off, so
  // any token keeps the surface open. Only "off and no tokens" demotes it.
  const inUse = state.enabled || state.tokens.length > 0;

  /**
   * Copy both client entries. The secret is the one the reveal is showing, or
   * the placeholder; this action never asks the desk for a token.
   */
  function copyConfig(): void {
    if (!navigator.clipboard || !clientInfo) return;
    void navigator.clipboard
      .writeText(mcpClientConfigJson({ port: clientInfo.port, shimPath: clientInfo.shimPath, secret: secret || null }))
      .then(() => {
        setCopiedConfig(true);
        window.setTimeout(() => setCopiedConfig(false), 1500);
      })
      .catch(() => undefined);
  }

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
      <ExpiryControl
        id="settings-mcp-expiry-new"
        value={newExpiry}
        disabled={busy}
        onChange={(choice) => setNewExpiry(choice)}
      />
      <button
        type="button"
        className="ghost"
        data-testid="settings-mcp-generate"
        disabled={busy}
        onClick={() => {
          void run(async () => {
            const bridge = api();
            if (!bridge) return;
            const known = new Set(state.tokens.map((token) => token.id));
            const next = await bridge.mcpGenerate(label);
            // Generate takes only a label, so a duration chosen here is applied to the new token right after.
            const created = next.state.tokens.find((token) => !known.has(token.id));
            // The secret is shown first. It is shown this once, whatever happens to the expiry after it.
            setState(next.state);
            setSecret(next.secret);
            // The reveal names what was made, from the label the desk kept for it. The typed
            // name stays in the box too, so a token that was made does not read as a failure.
            setCreatedLabel(created?.label ?? label);
            setNewExpiry("never");
            const duration = expiryDuration(newExpiry);
            if (duration === null || !created) return;
            setState(await bridge.mcpSetExpiry(created.id, Date.now() + duration));
          });
        }}
      >
        Generate token
      </button>
      {secret ? (
        <div data-testid="settings-mcp-reveal">
          <p className="count">{revealNote(createdLabel)}</p>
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
            onClick={() => {
              setSecret("");
              setCreatedLabel("");
              setLabel("");
            }}
          >
            Done
          </button>
        </div>
      ) : null}
      <CopyClientConfig
        busy={busy}
        copied={copiedConfig}
        info={clientInfo}
        secret={secret}
        onCopy={copyConfig}
      />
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
                <p className="count" data-testid={`settings-mcp-last-used-${token.id}`}>{tokenTimesLine(token, now)}</p>
                <ExpiryControl
                  id={`settings-mcp-expiry-${token.id}`}
                  value={expiryChoice(token.expiresAt, now)}
                  disabled={busy}
                  onChange={(choice) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      const duration = expiryDuration(choice);
                      setState(await bridge.mcpSetExpiry(token.id, duration === null ? null : Date.now() + duration));
                    });
                  }}
                />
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
                  id={`settings-mcp-chat-as-self-${token.id}`}
                  checked={token.allowChatAsSelf === true}
                  disabled={busy}
                  onChange={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetAllow(token.id, { allowChatAsSelf: checked }));
                    });
                  }}
                >
                  Let this assistant post in chat as you
                </CheckRow>
                <p className="count" data-testid={`settings-mcp-chat-as-self-warning-${token.id}`}>
                  Messages it sends appear under your name, as if you typed them. Only turn this on for an assistant you trust completely.
                </p>
                <CheckRow
                  id={`settings-mcp-new-webhooks-${token.id}`}
                  checked={token.allowNewWebhooks === true}
                  disabled={busy}
                  onChange={(checked) => {
                    void run(async () => {
                      const bridge = api();
                      if (!bridge) return;
                      setState(await bridge.mcpSetAllow(token.id, { allowNewWebhooks: checked }));
                    });
                  }}
                >
                  Let this assistant use new webhook addresses in actions
                </CheckRow>
                <p className="count" data-testid={`settings-mcp-new-webhooks-warning-${token.id}`}>
                  A webhook can send stream events to an address the assistant chooses. Only turn this on for an assistant you trust.
                </p>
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
                {MCP_CATEGORIES.map((category) => (
                  <CategoryGrant
                    key={category.key}
                    id={token.id}
                    category={category}
                    granted={grants[category.key]}
                    skip={optOut[category.key]}
                    busy={busy}
                    onGrant={(checked) => {
                      void run(async () => {
                        const bridge = api();
                        if (!bridge) return;
                        setState(await bridge.mcpSetGrants(token.id, { [category.key]: checked }));
                      });
                    }}
                    onSkip={(checked) => {
                      void run(async () => {
                        const bridge = api();
                        if (!bridge) return;
                        setState(await bridge.mcpSetOptOut(token.id, { [category.key]: checked }));
                      });
                    }}
                  />
                ))}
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

/** One guarded category on a token: its grant, the line on what it gates, and its own "Don't ask for this" box. */
function CategoryGrant({
  id,
  category,
  granted,
  skip,
  busy,
  onGrant,
  onSkip,
}: {
  id: string;
  category: (typeof MCP_CATEGORIES)[number];
  granted: boolean;
  skip: boolean;
  busy: boolean;
  onGrant: (checked: boolean) => void;
  onSkip: (checked: boolean) => void;
}) {
  return (
    <div className="mcp-grant">
      <CheckRow
        id={`settings-mcp-grant-${category.key}-${id}`}
        checked={granted}
        disabled={busy}
        onChange={onGrant}
      >
        {category.label}
      </CheckRow>
      <p className="count" data-testid={`settings-mcp-detail-${category.key}-${id}`}>{category.detail}</p>
      <CheckRow
        id={`settings-mcp-skip-${category.key}-${id}`}
        checked={skip}
        disabled={busy}
        onChange={onSkip}
      >
        Don't ask for this
      </CheckRow>
    </div>
  );
}

/** The copy button, the note on what the config carries, and the real stdio shim path. */
function CopyClientConfig({
  busy,
  copied,
  info,
  secret,
  onCopy,
}: {
  busy: boolean;
  copied: boolean;
  info: { shimPath: string } | null;
  secret: string;
  onCopy: () => void;
}) {
  return (
    <div data-testid="settings-mcp-copy-config-block">
      <button
        type="button"
        className="ghost"
        data-testid="settings-mcp-copy-config"
        disabled={busy || !info}
        onClick={onCopy}
      >
        {copied ? "Config copied" : "Copy client config"}
      </button>
      <p className="count" data-testid="settings-mcp-copy-note">{copyNote(secret, info)}</p>
      {info ? (
        <p className="count" data-testid="settings-mcp-shim-path">
          stdio shim <code>{info.shimPath}</code>
        </p>
      ) : null}
    </div>
  );
}

/**
 * What the copied client config contains, and whether the token in it is the
 * revealed one or the placeholder. The placeholder is the only thing shown
 * once the reveal is gone; nothing here can bring a secret back.
 */
function copyNote(secret: string, info: { shimPath: string } | null): string {
  if (!info) return "The bundled shim's path is not available yet, so the client config cannot be copied.";
  if (!secret) {
    return "No token is revealed now, so the copied config has a placeholder in place of the token. Generate a new token and leave it showing to copy the config with it.";
  }
  return "Copies one HTTP entry and one stdio entry under mcpServers; keep the one your assistant uses. The stdio entry points at the shim bundled with the app, and the token shown above is included.";
}

/** The expiry choice for one token, or for the token about to be made. Choosing Never takes the expiry off; a duration sets it from now. */
function ExpiryControl({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: string;
  disabled: boolean;
  onChange: (choice: string) => void;
}) {
  return (
    <label htmlFor={id}>
      Expires
      <select
        id={id}
        data-testid={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {EXPIRY_CHOICES.map((choice) => (
          <option key={choice.value} value={choice.value}>{choice.label}</option>
        ))}
        {/* Not a choice: it is what the control shows for a token that has already expired, so every choice stays one the person can pick. */}
        {value === "expired" ? <option value="expired" disabled>Expired</option> : null}
      </select>
    </label>
  );
}

/**
 * When the token was made, when it stops working, and when a request last
 * used it, on one line under the token's name. The last-used part reads
 * "Last used ..." or "Never" until a request has used the token. A row
 * without a usable creation time shows only the last-used part. A token
 * with no expiry says nothing about one; with one it reads "Expires ..." or
 * "Expired".
 */
function tokenTimes(token: McpPublicToken, now: number): string {
  const used = token.lastUsedAt === null ? "Never" : `Last used ${localTime(token.lastUsedAt)}`;
  const line = token.createdAt > 0 ? `Created ${localTime(token.createdAt)} · ${used}` : used;
  if (typeof token.expiresAt !== "number" || !Number.isFinite(token.expiresAt) || token.expiresAt <= 0) return line;
  return token.expiresAt <= now ? `${line} · Expired` : `${line} · Expires ${localTime(token.expiresAt)}`;
}

/**
 * The token's times line, then the short fragment of its id. A token made
 * before names had to be unique can share its name with another, and the
 * fragment is what tells the two cards apart at a glance. The fragment shows
 * even when the times line has nothing on it.
 */
function tokenTimesLine(token: McpPublicToken, now: number): string {
  const times = tokenTimes(token, now);
  const fragment = `#${token.id.slice(0, 8)}`;
  return times ? `${times} · ${fragment}` : fragment;
}

/**
 * What the reveal says: the token it made, by the name the desk kept for it,
 * and then the one warning that the secret is shown this once. A reveal with
 * no name to show (which the screen does not open) keeps the warning alone.
 */
function revealNote(label: string): string {
  const warning = "Copy this token now. It will not be shown again.";
  return label ? `Token "${label}" created. ${warning}` : warning;
}

/** A time in ms as this computer shows it: the date and the time of day. */
function localTime(at: number): string {
  return new Date(at).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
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
