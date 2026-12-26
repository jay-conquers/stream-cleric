import { useEffect, useState, type ReactNode } from "react";
import { allows, api } from "../../api";
import { brand } from "../../../shared/brand";
import { KICK_RELAY_DOCS_URL } from "../../../shared/kick/docs";
import { kickRelayStatus } from "../../../shared/kick/protocol";
import { TWITCH_SCOPE_REASONS, youtubeChannelIdFromInput } from "../../settings-form";
import type { YoutubeDeskState } from "../../../shared/youtube/desk-state";
import { connectionSlotNote, connectedAsLabel } from "../../../shared/platform/connection-clarity";
import { OpenExternalFallback, useExternalOpen } from "../../external-open";
import { CheckRow } from "../CheckRow";
import { ObsConnectionForm } from "../ObsConnectionForm";
import { OptionalCountPrompt, YoutubeUploadsPrompt } from "../OptionalCountPrompt";
import { PlatformPicker } from "../PlatformPicker";
import { QuotaMeter } from "../bot-editors";
import { CredentialField, Field, blockEnter } from "./fields";
import { useSettingsView } from "./settings-context";
import { SettingsSection } from "./fields";

/**
 * The console steps start open until a client ID is saved, then start closed.
 * `open` stays in sync with the click, so a saved client ID does not pin it shut.
 * The draft in the field does not count as saved. A new saved value remounts the
 * details so the starting position follows the file, not the keystrokes.
 */
function TwitchAppRecipe({ savedClientId, children }: { savedClientId: string; children: ReactNode }) {
  const saved = savedClientId.trim() !== "";
  return (
    <TwitchAppRecipeBody key={saved ? "saved" : "empty"} saved={saved}>
      {children}
    </TwitchAppRecipeBody>
  );
}

function TwitchAppRecipeBody({ saved, children }: { saved: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(!saved);
  return (
    <details
      className="more-disclosure"
      data-testid="twitch-app-recipe"
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        setOpen((current) => (current === next ? current : next));
      }}
    >
      {children}
    </details>
  );
}

export function AccountsSection() {
  const vm = useSettingsView();
  const { auth, botMode, botNote, botSnap, botToken, botTokenSet, botUrl, botUrlSet, busy, changePlatform, channel, cipherAvailable, clientId, connectKick, connectTwitchBot, connectYoutubeBot, connectYoutubeChannel, fieldError, focusField, kickClientId, kickClientSecret, kickDesk, kickOn, kickSecret, kickUrl, logoutTwitchBot, logoutYoutubeBot, logoutYoutubeChannel, obs, onAllowCount, onAllowUploads, onKickDeskChange, onLogin, onLogout, onOpenConsole, onSave, rumbleOn, saveBotConnection, saveObs, setBotMode, setBotSnap, setBotToken, setBotUrl, setChannel, setClientId, setError, setKickClientId, setKickClientSecret, setKickSecret, setKickUrl, setYoutube, settings, stageDraft, status, twitchBotError, twitchCountNote, twitchOn, youtube, youtubeCountNote, youtubeDesk, youtubeError, youtubeOn, youtubeUploadsNote } = vm;
  return (
    <SettingsSection id="platforms">
              <p className="count">
                At least one stays on. Turning one off stops its connection. Logins stay saved.
              </p>
              {cipherAvailable ? null : (
                <p className="count" data-testid="secret-storage-notice">
                  No system key store found — logins are stored as private files only
                </p>
              )}
              <div data-setting="platforms">
                <PlatformPicker selection={settings.platforms} onToggle={(id, on) => void changePlatform(id, on)} />
              </div>

              {twitchOn ? (
                <div className="settings-block">
                  <h4>Twitch</h4>
                  <Field id="settings-twitch-channel" label="Chat channel" error={fieldError("twitchChannel")}>
                    <input
                      id="settings-twitch-channel"
                      data-setting="twitchChannel"
                      value={channel}
                      spellCheck={false}
                      placeholder="Blank uses the account you logged in with"
                      onChange={(event) => {
                        setChannel(event.target.value);
                        stageDraft({ twitchChannel: event.target.value });
                      }}
                    />
                  </Field>
                  <div className="account">
                    <h4>Account</h4>
                    <p className="count">Connects your Twitch channel account for chat and moderation.</p>
                    {auth.loggedIn ? (
                      <>
                        <p>
                          Channel connected as <strong>{auth.login}</strong>.
                        </p>
                        {auth.missingScopes.includes("bits:read") && (
                          <p className="form-error" data-testid="twitch-cheer-scope">
                            Log in again to show cheers. Chat still works.
                          </p>
                        )}
                        {auth.missingScopes.includes("channel:manage:clips") && (
                          <p className="form-error" data-testid="twitch-clips-scope">
                            Log in again to allow making clips from your past VODs when Highlights is ready. Everything else still works.
                          </p>
                        )}
                        {auth.missingScopes.some((scope) => scope === "channel:read:hype_train" || scope === "channel:read:goals" || scope === "channel:read:charity") && (
                          <p className="form-error" data-testid="twitch-alert-scope">
                            Log in again to show Hype Train, goal, and charity alerts. Chat still works.
                          </p>
                        )}
                        {auth.missingScopes.includes("channel:read:redemptions") && (
                          <p className="form-error" data-testid="twitch-redeem-scope">
                            Log in again to read channel points. Chat still works.
                          </p>
                        )}
                        {auth.missingScopes.some((scope) => scope !== "bits:read" && scope !== "channel:manage:clips" && scope !== "channel:read:redemptions" && scope !== "channel:read:hype_train" && scope !== "channel:read:goals" && scope !== "channel:read:charity") && (
                          <p className="form-error">Log in again to allow the missing permission.</p>
                        )}
                        <button type="button" className="ghost" aria-label="Log out of Twitch" onClick={onLogout}>
                          Log out
                        </button>
                      </>
                    ) : (
                      <>
                        <p>Not signed in.</p>
                        {!clientId.trim() ? <p className="count">Log in stays off until the client ID below is saved.</p> : null}
                        <button type="button" className="primary" aria-label="Log in to Twitch" onClick={onLogin} disabled={!clientId.trim()}>
                          Log in
                        </button>
                      </>
                    )}
                  </div>
                  <CheckRow
                    id="settings-twitch-subs"
                    setting="optionalCounts.twitchSubs"
                    checked={settings.optionalCounts.twitchSubs}
                    onChange={(on) => {
                      void onSave({ optionalCounts: { ...settings.optionalCounts, twitchSubs: on } });
                    }}
                  >
                    Show subscriber count
                  </CheckRow>
                  {twitchCountNote ? <OptionalCountPrompt note={twitchCountNote} onAllow={onAllowCount} /> : null}
                  <TwitchBotAccount
                    channelConnected={auth.loggedIn}
                    login={botSnap?.login ?? null}
                    botLogin={botSnap?.botLogin ?? null}
                    busy={busy}
                    canConnect={Boolean(clientId.trim())}
                    error={twitchBotError}
                    onConnect={() => void connectTwitchBot()}
                    onLogout={() => void logoutTwitchBot()}
                  />
                  <WhoPosts
                    name="twitch"
                    mode={botSnap?.platforms.find((item) => item.id === "twitch")?.accountMode ?? "bot"}
                    busy={busy}
                    onMode={(mode) => {
                      void api()?.botSaveAccounts({ twitch: mode }).then((next) => setBotSnap(next)).catch((err: unknown) => {
                        setError(err instanceof Error ? err.message : "Could not choose who posts.");
                      });
                    }}
                  />
                  <div className="register">
                    <h4>Twitch app</h4>
                    <CredentialField
                      key={settings.twitchClientId}
                      id="settings-client-id"
                      label="Twitch client ID"
                      saved={settings.twitchClientId.trim() !== ""}
                      error={fieldError("twitchClientId")}
                    >
                      <Field id="settings-client-id" label="Twitch client ID" error={fieldError("twitchClientId")}>
                        <input
                          id="settings-client-id"
                          data-testid="settings-client-id"
                          data-setting="twitchClientId"
                          value={clientId}
                          spellCheck={false}
                          autoCapitalize="off"
                          placeholder="From the Twitch developer console"
                          onChange={(event) => {
                            setClientId(event.target.value);
                            stageDraft({ twitchClientId: event.target.value });
                          }}
                        />
                      </Field>
                    </CredentialField>
                    <TwitchAppRecipe savedClientId={settings.twitchClientId}>
                      <summary>Register the Twitch app</summary>
                      <p>Do this once, as the channel account, at the Twitch developer console. Create a new app. Do not reuse a Firebot client.</p>
                      <ol>
                        <li>Name: {brand.displayName} (optional if this app is already registered; the client ID stays the same)</li>
                        <li>
                          OAuth Redirect URLs: <code>http://localhost</code>
                        </li>
                        <li>
                          Bot account redirect: <code>http://localhost:{brand.portalPort}/portal/callback</code>
                        </li>
                        <li>Category: Application Integration</li>
                        <li>Client type: Public</li>
                        <li>Create, then copy the Client ID into the field above</li>
                      </ol>
                      <button type="button" className="ghost" onClick={onOpenConsole}>
                        Open Twitch developer console
                      </button>
                      <p className="count">{brand.displayName} never asks for a Twitch client secret.</p>
                    </TwitchAppRecipe>
                    <details className="more-disclosure">
                      <summary>What Twitch will ask you to allow</summary>
                      <ul className="scope-list">
                        {TWITCH_SCOPE_REASONS.map(([scope, reason]) => (
                          <li key={scope}>
                            <code>{scope}</code>
                            <span>{reason}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                    <p className="count">
                      An older login can be missing a permission from the list above. Log in again and approve the new prompt. Chat and moderation keep working before you do. Channel points wait until that permission is granted. Twitch only lets an app manage rewards it created.
                    </p>
                  </div>
                </div>
              ) : null}

              {youtubeOn ? (
                <div className="settings-block">
                  <h4>YouTube</h4>
                  <Field
                    id="settings-youtube-channel"
                    label="YouTube channel ID"
                    hint="Paste a channel link or ID. Reading chat works before you connect Google."
                    error={fieldError("youtubeChannelId")}
                  >
                    <input
                      id="settings-youtube-channel"
                      data-setting="youtubeChannelId"
                      value={youtube}
                      spellCheck={false}
                      placeholder="Channel link or ID"
                      onBlur={(event) => {
                        const id = youtubeChannelIdFromInput(event.currentTarget.value);
                        setYoutube(id);
                        stageDraft({ youtubeChannelId: id });
                      }}
                      onChange={(event) => {
                        setYoutube(event.target.value);
                        stageDraft({ youtubeChannelId: event.target.value });
                      }}
                    />
                  </Field>
                  <CheckRow
                    id="settings-youtube-members"
                    setting="optionalCounts.youtubeMembers"
                    checked={settings.optionalCounts.youtubeMembers}
                    onChange={(on) => {
                      void onSave({ optionalCounts: { ...settings.optionalCounts, youtubeMembers: on } });
                    }}
                  >
                    Show member count
                  </CheckRow>
                  {youtubeCountNote ? <OptionalCountPrompt note={youtubeCountNote} onAllow={onAllowCount} /> : null}
                  <YoutubeAccounts
                    desk={youtubeDesk}
                    botAccount={botSnap?.platforms.find((item) => item.id === "youtube")?.separateAccount ?? null}
                    botLogin={botSnap?.youtubeLogin ?? (youtubeDesk?.purpose === "bot" ? youtubeDesk.login : null)}
                    busy={busy}
                    error={youtubeError}
                    onConnect={() => void connectYoutubeChannel()}
                    onLogout={() => void logoutYoutubeChannel()}
                    onConnectBot={() => void connectYoutubeBot()}
                    onLogoutBot={() => void logoutYoutubeBot()}
                  />
                  {youtubeUploadsNote ? <YoutubeUploadsPrompt note={youtubeUploadsNote} onAllow={onAllowUploads} /> : null}
                  <WhoPosts
                    name="youtube"
                    mode={botSnap?.platforms.find((item) => item.id === "youtube")?.accountMode ?? "bot"}
                    busy={busy}
                    onMode={(mode) => {
                      void api()?.botSaveAccounts({ youtube: mode }).then((next) => setBotSnap(next)).catch((err: unknown) => {
                        setError(err instanceof Error ? err.message : "Could not choose who posts.");
                      });
                    }}
                  />
                  <YoutubeGoogleClient />
                </div>
              ) : null}

              {kickOn ? (
                <div className="settings-block kick-settings" data-testid="kick-settings">
                  <h4>Kick</h4>
                  <p className="count">
                    Kick chat uses the relay on the Tips relay card. Donations use that same address and secret.
                  </p>
                  <button type="button" className="text-button" data-testid="open-tips-relay" onClick={() => focusField("platforms", "settings-kick-relay-url")}>
                    Open the relay address
                  </button>
                  <h4>Kick app</h4>
                  <CredentialField
                    key={kickDesk?.clientId ?? ""}
                    id="settings-kick-client-id"
                    label="Kick client ID"
                    saved={Boolean(kickDesk?.clientId.trim())}
                  >
                    <Field id="settings-kick-client-id" label="Kick client ID">
                      <input
                        id="settings-kick-client-id"
                        data-setting="kickClient.clientId"
                        value={kickClientId || kickDesk?.clientId || ""}
                        spellCheck={false}
                        placeholder="From your Kick developer app"
                        onKeyDown={blockEnter}
                        onChange={(event) => setKickClientId(event.target.value)}
                      />
                    </Field>
                  </CredentialField>
                  <CredentialField
                    id="settings-kick-client-secret"
                    label="Kick client secret"
                    saved={kickDesk?.clientSecretSet === true}
                  >
                    <Field id="settings-kick-client-secret" label="Kick client secret">
                      <input
                        id="settings-kick-client-secret"
                        data-setting="kickClient.clientSecret"
                        type="password"
                        value={kickClientSecret}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={kickDesk?.clientSecretSet ? "Saved. Leave blank to keep it." : "From your Kick developer app"}
                        onKeyDown={blockEnter}
                        onChange={(event) => setKickClientSecret(event.target.value)}
                      />
                    </Field>
                  </CredentialField>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy}
                    onClick={() => {
                      void api()
                        ?.kickSaveClient({ clientId: kickClientId || kickDesk?.clientId || "", clientSecret: kickClientSecret })
                        .then((next) => {
                          onKickDeskChange?.(next);
                          setKickClientId(next.clientId);
                          setKickClientSecret("");
                        })
                        .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save the Kick app."));
                    }}
                  >
                    Save Kick app
                  </button>
                  <div className="tts-actions">
                    {kickDesk?.loggedIn ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        aria-label="Log out of Kick"
                        onClick={() => void api()?.kickLogout().then((next) => onKickDeskChange?.(next))}
                      >
                        Log out
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="primary"
                        disabled={busy}
                        aria-label="Log in to Kick"
                        onClick={() => void connectKick()}
                      >
                        Log in
                      </button>
                    )}
                  </div>
                  <div className="count">
                    {kickDesk?.loggedIn ? `Connected as ${kickDesk.account || "your Kick account"}.` : "Not signed in."}{" "}
                    <details className="more-disclosure">
                      <summary>What Kick can do</summary>
                      <p>Kick posts as this account. A separate bot account, channel points, follow age, and shoutouts are not available on Kick.</p>
                    </details>
                  </div>
                  {kickDesk?.loggedIn && !kickDesk.scopes.includes("channel:write") ? (
                    <p className="form-error">Log in again to edit the Kick title. Chat still works.</p>
                  ) : null}
                </div>
              ) : null}

              {rumbleOn ? (
                <div className="settings-block" data-testid="rumble-settings">
                  <h4>Rumble</h4>
                  <RumbleSettings busy={busy} detail={status.rumble.detail} />
                </div>
              ) : null}

              <div className="settings-block" data-testid="tips-relay">
                <h4>Tips relay</h4>
                <p className="count">
                  Ko-fi, Fourthwall, and Kick chat share this relay. Kick can stay off.
                </p>
                <p className="count" data-testid="kick-relay-status">
                  {kickRelayStatus({
                    relayUrl: settings.kickRelayUrl,
                    secretSet: kickDesk?.relaySecretSet === true,
                    detail: kickOn ? status.kick.detail : "",
                  })}
                </p>
                <p className="count">
                  You run the relay yourself for now.{" "}
                  <a
                    href={KICK_RELAY_DOCS_URL}
                    onClick={(event) => {
                      event.preventDefault();
                      void api()?.openExternal(KICK_RELAY_DOCS_URL);
                    }}
                  >
                    Self-hosting instructions
                  </a>
                </p>
                <CredentialField
                  key={settings.kickRelayUrl}
                  id="settings-kick-relay-url"
                  label="Relay address"
                  saved={settings.kickRelayUrl.trim() !== ""}
                  error={fieldError("kickRelayUrl")}
                >
                  <Field id="settings-kick-relay-url" label="Relay address" error={fieldError("kickRelayUrl")}>
                    <input
                      id="settings-kick-relay-url"
                      data-setting="kickRelayUrl"
                      value={kickUrl}
                      spellCheck={false}
                      placeholder="wss://relay.example.com/v1/events"
                      onChange={(event) => {
                        setKickUrl(event.target.value);
                        stageDraft({ kickRelayUrl: event.target.value });
                      }}
                    />
                  </Field>
                </CredentialField>
                <CredentialField
                  id="settings-kick-relay-secret"
                  label="Relay secret"
                  saved={kickDesk?.relaySecretSet === true}
                >
                  <Field id="settings-kick-relay-secret" label="Relay secret">
                    <input
                      id="settings-kick-relay-secret"
                      data-setting="kickRelay.secret"
                      type="password"
                      value={kickSecret}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={kickDesk?.relaySecretSet ? "Saved. Leave blank to keep it." : "At least 16 characters"}
                      onKeyDown={blockEnter}
                      onChange={(event) => setKickSecret(event.target.value)}
                    />
                  </Field>
                </CredentialField>
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => {
                    void api()
                      ?.kickSaveRelay({ secret: kickSecret })
                      .then((next) => {
                        onKickDeskChange?.(next);
                        setKickSecret("");
                      })
                      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save the relay secret."));
                  }}
                >
                  Save relay secret
                </button>
              </div>

              <div className="settings-block" data-testid="obs-connection">
                <h4>OBS</h4>
                <p className="count">OBS WebSocket. Scene changes stay on the Overlay tab.</p>
                <ObsConnectionForm obs={obs} onSave={saveObs} />
              </div>

              <div className="settings-block" data-testid="settings-block-bot">
                <h4>Bot</h4>
                {allows(api()?.capabilities, "botLink") ? (
                  <>
                    <p className="count">
                      On a server I run uses a bot you host. It does not start a second bot here.
                    </p>
                    <Field id="settings-bot-mode" label="Mode">
                      <select
                        id="settings-bot-mode"
                        data-setting="botLink.mode"
                        value={botMode}
                        onKeyDown={blockEnter}
                        onChange={(event) => setBotMode(event.target.value === "server" ? "server" : "embedded")}
                      >
                        <option value="embedded">On this computer</option>
                        <option value="server">On a server I run</option>
                      </select>
                    </Field>
                    <CredentialField
                      id="settings-bot-connection"
                      label="Server connection"
                      saved={botUrlSet && botTokenSet}
                      focusIds={["settings-bot-url", "settings-bot-token"]}
                    >
                      <Field id="settings-bot-url" label="Server URL">
                        <input
                          id="settings-bot-url"
                          data-setting="botLink.serverUrl"
                          value={botUrl}
                          onKeyDown={blockEnter}
                          onChange={(event) => setBotUrl(event.target.value)}
                          placeholder="https://bot.example.com"
                          spellCheck={false}
                        />
                      </Field>
                      <Field id="settings-bot-token" label="Admin token">
                        <input
                          id="settings-bot-token"
                          data-setting="botLink.adminToken"
                          type="password"
                          value={botToken}
                          autoComplete="off"
                          onKeyDown={blockEnter}
                          onChange={(event) => setBotToken(event.target.value)}
                          placeholder={botTokenSet ? "Saved. Type a new one to replace it." : "Admin token"}
                          spellCheck={false}
                        />
                      </Field>
                      <button type="button" className="primary" disabled={busy} onClick={() => void saveBotConnection()}>
                        Save bot connection
                      </button>
                      {botNote ? <p className="saved">{botNote}</p> : null}
                    </CredentialField>
                  </>
                ) : null}
                <p className="count">If you run the bot on a server, the admin token is the same value as {brand.envPrefix}_BOT_API_KEY.</p>
              </div>
    </SettingsSection>
  );
}

function RumbleSettings({ busy, detail }: { busy: boolean; detail: string }) {
  const [url, setUrl] = useState("");
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    void api()
      ?.rumbleDeskState()
      .then((state) => setSaved(state.apiUrlSet))
      .catch(() => undefined);
  }, []);
  return (
    <div data-testid="rumble-api">
      <p className="count">
        Rumble is read-only in Stream Cleric: chat, follows, subs, gifted subs, and Rants arrive here, but nothing can be sent or moderated — Rumble's official API doesn't offer those.
      </p>
      <p className="count">
        Create your Live Stream API address at rumble.com/account/livestream-api and paste it below. Treat it like a password — it contains your stream key. It is stored sealed on this computer and never shown again.
      </p>
      <Field id="settings-rumble-api-url" label="Live Stream API URL">
        <input
          id="settings-rumble-api-url"
          data-setting="rumbleApi.url"
          type="password"
          value={url}
          spellCheck={false}
          autoComplete="off"
          placeholder={saved ? "Saved. Paste a new address to replace it." : "Paste the address from Rumble"}
          onKeyDown={blockEnter}
          onChange={(event) => setUrl(event.target.value)}
        />
      </Field>
      <div className="tts-actions">
        <button
          type="button"
          className="ghost"
          disabled={busy || !url.trim()}
          onClick={() => {
            void api()
              ?.rumbleSaveApi({ url })
              .then((state) => {
                setSaved(state.apiUrlSet);
                setUrl("");
                setNote("Saved.");
              })
              .catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not save the Rumble address."));
          }}
        >
          Save Rumble address
        </button>
        {saved ? (
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => {
              void api()
                ?.rumbleClearApi()
                .then((state) => {
                  setSaved(state.apiUrlSet);
                  setNote("Removed.");
                })
                .catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not remove the Rumble address."));
            }}
          >
            Remove saved address
          </button>
        ) : null}
      </div>
      <p className="count" data-testid="rumble-status">
        {detail}
      </p>
      {note ? <p className="count">{note}</p> : null}
    </div>
  );
}

function YoutubeGoogleClient() {
  const [clientId, setClientId] = useState("");
  // The saved ID, apart from the draft, decides whether the unit is set.
  const [savedClientId, setSavedClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [secretSet, setSecretSet] = useState(false);
  const [fromEnv, setFromEnv] = useState(false);
  const [poll, setPoll] = useState(false);
  const [quota, setQuota] = useState<{ usedUnits: number; dailyLimit: number; state: string; detail: string } | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    void api()?.botState().then((state) => {
      setClientId(state.googleClientId);
      setSavedClientId(state.googleClientId);
      setSecretSet(state.googleClientSecretSet);
      setFromEnv(state.googleClientFromEnv);
      setPoll(state.youtubeApiPoll);
      setQuota(state.platforms.find((item) => item.id === "youtube")?.quota ?? null);
    }).catch(() => undefined);
  }, []);
  return (
    <div data-testid="youtube-google-client">
      <h4>Google</h4>
      <p className="count">Copy this redirect into Google: http://127.0.0.1:4799/youtube/callback</p>
      <CredentialField
        id="settings-google-client"
        label="Google client"
        saved={(savedClientId.trim() !== "" || fromEnv) && secretSet}
        focusIds={["settings-google-client-id"]}
      >
        <Field id="settings-google-client-id" label="Google client ID">
          <input
            id="settings-google-client-id"
            value={clientId}
            spellCheck={false}
            autoComplete="off"
            placeholder={fromEnv ? "Using the client ID from the environment." : "apps.googleusercontent.com"}
            onChange={(event) => setClientId(event.target.value)}
          />
        </Field>
        <Field id="settings-google-client-secret" label="Google client secret">
          <input
            id="settings-google-client-secret"
            type="password"
            value={secret}
            autoComplete="off"
            placeholder={secretSet ? "A secret is already stored" : "Paste the client secret"}
            onChange={(event) => setSecret(event.target.value)}
          />
        </Field>
        <button
          type="button"
          className="ghost"
          onClick={() => {
            void api()?.botSaveGoogleClient({ clientId, clientSecret: secret }).then(() => {
              setSecret("");
              setSecretSet(true);
              setSavedClientId(clientId);
              setNote("Saved");
            }).catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not save the Google client."));
          }}
        >
          Save Google client
        </button>
        {note ? <p className="count">{note}</p> : null}
      </CredentialField>
      <details className="more-disclosure">
        <summary>More</summary>
        <CheckRow id="settings-youtube-api-poll" checked={poll} onChange={(checked) => {
          setPoll(checked);
          void api()?.botSaveAccounts({ youtubeApiPoll: checked });
        }}>
          Also read chat through the YouTube API
        </CheckRow>
        <p className="count">Leave this off. It can use up YouTube’s daily limit. It turns on by itself only if normal reading fails three times.</p>
        <QuotaMeter quota={quota} />
      </details>
    </div>
  );
}


export function TwitchBotAccount({
  channelConnected,
  login,
  botLogin,
  busy,
  canConnect,
  error,
  onConnect,
  onLogout,
}: {
  channelConnected: boolean;
  login: { userCode: string; verificationUri: string } | null;
  botLogin: string | null;
  busy: boolean;
  canConnect: boolean;
  error: string | null;
  onConnect: () => void;
  onLogout: () => void;
}) {
  const external = useExternalOpen();
  const slotNote = connectionSlotNote(channelConnected, Boolean(botLogin));
  return (
    <div className="account-slot" data-testid="twitch-bot-account">
      <h4>Bot account</h4>
      <p className="count">Connects a separate Twitch account for posting and moderation. Use the bot account, not your channel account.</p>
      <p className="count" data-testid="twitch-bot-status">
        {botLogin ? connectedAsLabel("bot", botLogin) : "Bot account: not connected."}
      </p>
      {login ? (
        <div className="banner">
          <p>
            Approve <strong>{login.userCode}</strong>. Use the bot account, not your channel account.
          </p>
          <button type="button" className="primary" onClick={() => external.open(login.verificationUri)}>
            Open Twitch
          </button>
        </div>
      ) : null}
      {slotNote ? <p className="count" data-testid="twitch-slot-note">{slotNote}</p> : null}
      <OpenExternalFallback url={external.failedUrl} />
      {!canConnect ? <p className="count">Connect stays off until the client ID below is saved.</p> : null}
      <div className="tts-actions">
        <button type="button" className="primary" disabled={busy || !canConnect} aria-label="Connect Twitch bot account" onClick={onConnect}>
          Connect bot account
        </button>
        <button type="button" className="ghost" disabled={busy || !botLogin} aria-label="Log out of the Twitch bot" onClick={onLogout}>
          Log out bot
        </button>
      </div>
      {error ? <p className="form-error" data-testid="twitch-bot-error">{error}</p> : null}
    </div>
  );
}

export function YoutubeAccounts({
  desk,
  botAccount,
  botLogin,
  busy,
  error,
  onConnect,
  onLogout,
  onConnectBot,
  onLogoutBot,
}: {
  desk: YoutubeDeskState | null;
  botAccount: string | null;
  botLogin: { verificationUri: string } | null;
  busy: boolean;
  error: string | null;
  onConnect: () => void;
  onLogout: () => void;
  onConnectBot: () => void;
  onLogoutBot: () => void;
}) {
  const external = useExternalOpen();
  const channelConnected = desk?.connected === true;
  const botConnected = Boolean(botAccount);
  const slotNote = connectionSlotNote(channelConnected, botConnected);
  const channelDetail = desk?.status && !/^Signed in as /i.test(desk.status) ? ` ${desk.status}` : "";
  return (
    <div data-testid="youtube-accounts">
      <div className="account-slot" data-testid="youtube-channel-slot">
        <h4>Channel account</h4>
        <p className="count">Connects the Google account for the YouTube channel you stream on.</p>
        <p className="count" data-testid="youtube-channel-status">
          {channelConnected ? connectedAsLabel("channel", desk?.account ?? null) : "Channel account: not connected."}
          {channelConnected ? channelDetail : desk?.status ? ` ${desk.status}` : ""}
        </p>
        {desk?.login && desk.purpose === "desk" ? (
          <div className="banner">
            <p>Approve YouTube for the channel account in the browser.</p>
            <button type="button" className="primary" onClick={() => external.open(desk.login!.verificationUri)}>
              Open Google
            </button>
          </div>
        ) : null}
        <div className="tts-actions">
          <button type="button" className="primary" disabled={busy} aria-label="Connect YouTube channel account" onClick={onConnect}>
            {desk?.reconnect ? "Reconnect" : "Connect channel account"}
          </button>
          <button type="button" className="ghost" disabled={busy || !desk?.connected} aria-label="Log out of YouTube" onClick={onLogout}>
            Log out channel
          </button>
        </div>
      </div>
      <div className="account-slot" data-testid="youtube-bot-slot">
        <h4>Bot account</h4>
        <p className="count">Connects a separate Google account for chat posts and moderation. Use a bot account, not your channel account.</p>
        <p className="count" data-testid="youtube-bot-status">
          {botConnected ? connectedAsLabel("bot", botAccount) : "Bot account: not connected."}
        </p>
        {botLogin ? (
          <div className="banner">
            <p>Approve YouTube for the bot account in the browser.</p>
            <button type="button" className="primary" onClick={() => external.open(botLogin.verificationUri)}>
              Open Google
            </button>
          </div>
        ) : null}
        <div className="tts-actions">
          <button type="button" className="primary" disabled={busy} aria-label="Connect YouTube bot account" onClick={onConnectBot}>
            Connect bot account
          </button>
          <button type="button" className="ghost" disabled={busy || !botConnected} aria-label="Log out of the YouTube bot" onClick={onLogoutBot}>
            Log out bot account
          </button>
        </div>
      </div>
      {slotNote ? <p className="count" data-testid="youtube-slot-note">{slotNote}</p> : null}
      <OpenExternalFallback url={external.failedUrl} />
      {error ? <p className="form-error" data-testid="youtube-accounts-error">{error}</p> : null}
    </div>
  );
}

function WhoPosts({
  name,
  mode,
  busy,
  onMode,
}: {
  name: string;
  mode: "channel" | "bot";
  busy: boolean;
  onMode: (mode: "channel" | "bot") => void;
}) {
  return (
    <fieldset className="composer-targets" data-testid={`${name}-who-posts`}>
      <legend>Who posts</legend>
      <label>
        <input type="radio" name={`${name}-who-posts`} checked={mode === "bot"} disabled={busy} onChange={() => onMode("bot")} />
        Separate bot account
      </label>
      <label>
        <input type="radio" name={`${name}-who-posts`} checked={mode === "channel"} disabled={busy} onChange={() => onMode("channel")} />
        Post as me
      </label>
    </fieldset>
  );
}
