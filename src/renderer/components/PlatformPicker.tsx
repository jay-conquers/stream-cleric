import { api } from "../api";
import { useState } from "react";
import { visiblePlatforms, enableKick, requestPlatformToggle, type PlatformSelection } from "../../shared/platform/selection";
import { Wordmark } from "./icons";
import { CheckRow } from "./CheckRow";
import { KickRelayDialog } from "./KickRelayNotice";

/** The same list the first-run screen and Settings use. */
export function PlatformPicker({
  selection,
  onToggle,
}: {
  selection: PlatformSelection;
  onToggle: (id: string, on: boolean) => void;
}) {
  const visible = visiblePlatforms();
  return (
    <div className="platform-picker" data-testid="platform-picker">
      {visible.map((entry) => {
        const on = selection.enabled.includes(entry.id);
        const last = on && selection.enabled.length === 1;
        return (
          <div key={entry.id}>
            <CheckRow id={`platform-${entry.id}`} checked={on} disabled={last} onChange={(checked) => onToggle(entry.id, checked)}>
              {entry.label}
            </CheckRow>
            {last ? <p className="form-note">At least one platform stays on.</p> : null}
          </div>
        );
      })}
    </div>
  );
}

export function FirstRunPlatforms({
  initial,
  twitchClientId = "",
  busy,
  error,
  onContinue,
  onSaveTwitch,
  initialStep = "platforms",
}: {
  initial: PlatformSelection;
  twitchClientId?: string;
  busy: boolean;
  error: string | null;
  onContinue: (selection: PlatformSelection, how?: "skip") => void;
  onSaveTwitch?: (selection: PlatformSelection, clientId: string) => void;
  initialStep?: "platforms" | "twitch";
}) {
  const [draft, setDraft] = useState(initial);
  const [notice, setNotice] = useState(false);
  const [step, setStep] = useState<"platforms" | "twitch">(initialStep);
  const [clientId, setClientId] = useState(twitchClientId);
  const needsTwitch = draft.enabled.includes("twitch") && !twitchClientId.trim();
  return (
    <main className="first-run">
      <section className="first-run-card" data-testid="first-run">
        <Wordmark className="boot-logo" alt="" />
        <div className="first-run-body">
        {step === "twitch" ? (
          <>
            <h1>Set up Twitch</h1>
            <p>Do this once at the Twitch developer console. Create a new app. Do not reuse a Firebot client.</p>
            <ol>
              <li>Name: Stream Cleric</li>
              <li>OAuth Redirect URL: http://localhost</li>
              <li>Category: Application Integration</li>
              <li>Client type: Public</li>
              <li>Create, then paste the Client ID below</li>
            </ol>
            <label>
              Twitch client ID
              <input data-testid="first-run-client-id" value={clientId} spellCheck={false} placeholder="Paste the client ID" onChange={(event) => setClientId(event.target.value)} />
            </label>
            <p className="count">Stream Cleric never asks for a Twitch client secret.</p>
            {error ? <p className="form-error">{error}</p> : null}
          </>
        ) : (
          <>
        <h1>Which platforms do you stream on?</h1>
        <p>Pick at least one. You can change this in Settings. Logins stay saved.</p>
        <PlatformPicker
          selection={draft}
          onToggle={(id, on) => {
            try {
              const result = requestPlatformToggle(draft, id, on);
              setDraft(result.next);
              if (result.confirmKick) setNotice(true);
            } catch {
              setDraft(draft);
            }
          }}
        />
        {error ? <p className="form-error">{error}</p> : null}
          </>
        )}
        </div>
        <div className="first-run-actions">
          {step === "twitch" ? (
            <>
              <button
                className="primary"
                type="button"
                disabled={busy || !clientId.trim()}
                onClick={() => {
                  if (onSaveTwitch) onSaveTwitch(draft, clientId.trim());
                  else onContinue(draft);
                }}
              >
                {busy ? "Saving" : "Save and log in"}
              </button>
              <button className="ghost" type="button" disabled={busy} onClick={() => onContinue(draft, "skip")}>
                Skip for now
              </button>
            </>
          ) : (
            <button
              className="primary"
              type="button"
              data-testid="first-run-continue"
              disabled={busy || draft.enabled.length === 0}
              onClick={() => {
                if (needsTwitch) setStep("twitch");
                else onContinue(draft);
              }}
            >
              {busy ? "Saving" : "Continue"}
            </button>
          )}
        </div>
      </section>
      {notice ? (
        <KickRelayDialog
          confirmLabel="Continue"
          onOpenDocs={(url) => void api()?.openExternal(url)}
          onCancel={() => setNotice(false)}
          onConfirm={() => {
            setDraft(enableKick(draft));
            setNotice(false);
          }}
        />
      ) : null}
    </main>
  );
}
