import { useEffect, useState } from "react";
import type { ObsConnectionPublic } from "../../shared/obs-connection";

/**
 * OBS WebSocket host, port, and password.
 * The password field never receives the saved password. An empty save keeps it.
 */
export function ObsConnectionForm({
  obs,
  onSave,
}: {
  obs: ObsConnectionPublic | null;
  onSave: (patch: { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean }) => Promise<void>;
}) {
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState("4455");
  const [password, setPassword] = useState("");
  const [allowRemote, setAllowRemote] = useState(false);
  const [connect, setConnect] = useState(false);

  useEffect(() => {
    if (!obs) return;
    setHost(obs.host);
    setPort(String(obs.port));
    setAllowRemote(obs.allowRemote);
    setConnect(obs.connect);
    setPassword("");
  }, [obs?.host, obs?.port, obs?.allowRemote, obs?.connect, obs?.hasPassword]);

  return (
    <div className="obs-connection" data-testid="obs-connection-form">
      <p className="count" data-testid="obs-connection-status">
        {obs?.connected ? "Connected to OBS." : "OBS is not connected."}
        {obs?.studioMode ? " Studio mode is on." : ""}
        {obs?.notice ? ` ${obs.notice}` : ""}
      </p>
      <div className="obs-fields">
        <label>
          OBS host
          <input id="settings-obs-host" aria-label="OBS host" value={host} onChange={(event) => setHost(event.target.value)} />
        </label>
        <label>
          OBS port
          <input id="settings-obs-port" aria-label="OBS port" value={port} onChange={(event) => setPort(event.target.value)} />
        </label>
        <label>
          OBS password
          <input
            id="settings-obs-password"
            aria-label="OBS password"
            type="password"
            value={password}
            placeholder={obs?.hasPassword ? "Password saved" : ""}
            autoComplete="new-password"
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
      </div>
      <div className="obs-options">
        <label className="check-row">
          <input type="checkbox" checked={connect} onChange={(event) => setConnect(event.target.checked)} />
          <span>Connect</span>
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            data-testid="obs-allow-remote"
            checked={allowRemote}
            onChange={(event) => setAllowRemote(event.target.checked)}
          />
          <span>Allow a host that is not this computer</span>
        </label>
      </div>
      <button
        type="button"
        onClick={() => {
          const parsed = Number(port);
          const typed = password;
          setPassword("");
          void onSave({
            host,
            port: Number.isInteger(parsed) ? parsed : undefined,
            password: typed,
            connect,
            allowRemote,
          });
        }}
      >
        Save OBS connection
      </button>
    </div>
  );
}
