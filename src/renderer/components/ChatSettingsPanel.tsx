import { useState } from "react";
import { api } from "../api";
import { draftsEqual } from "../draft-equal";
import {
  FOLLOWER_DURATION_MAX_MINUTES,
  SLOW_WAIT_MAX_SECONDS,
  SLOW_WAIT_MIN_SECONDS,
  type ChatSettingsPatch,
  type ChatSettingsView,
} from "../../shared/chat-settings";
import { UnsavedChangesBar } from "./UnsavedChangesBar";
import { useDirtyDraft } from "./useDirtyDraft";
import { saveOrThrow, useUnsavedLeave } from "./useUnsavedLeave";

interface Draft {
  slowMode: boolean;
  slowWait: string;
  followerMode: boolean;
  followerMinutes: string;
  subscriberMode: boolean;
  emoteMode: boolean;
  uniqueChatMode: boolean;
}

function toDraft(settings: ChatSettingsView): Draft {
  return {
    slowMode: settings.slowMode,
    slowWait: String(settings.slowModeWaitSeconds ?? 30),
    followerMode: settings.followerMode,
    followerMinutes: String(settings.followerModeDurationMinutes ?? 0),
    subscriberMode: settings.subscriberMode,
    emoteMode: settings.emoteMode,
    uniqueChatMode: settings.uniqueChatMode,
  };
}

/**
 * Twitch chat settings with a live read-back: the pane shows what Helix
 * reports, a save sends only what changed, and the values on screen after a
 * save are Twitch's answer — never the numbers that were sent.
 */
export function ChatSettingsPanel({
  settings,
  canManage,
}: {
  settings: ChatSettingsView | null;
  /** False when the login lacks moderator:manage:chat_settings; the settings stay readable. */
  canManage: boolean;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [baseline, setBaseline] = useState<Draft | null>(null);
  const [draftSource, setDraftSource] = useState<ChatSettingsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = useDirtyDraft(draft, baseline);

  // A fresh read-back replaces the draft while nothing is unsaved.
  // An edit in progress keeps its text until Save or Discard.
  if (settings && settings !== draftSource) {
    const next = toDraft(settings);
    setDraftSource(settings);
    if (draft === null || baseline === null || draftsEqual(draft, baseline)) {
      setDraft(next);
      setBaseline(next);
    }
  }

  async function refresh(): Promise<void> {
    setRefreshing(true);
    setError(null);
    try {
      await api()?.refreshChatSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Chat settings did not refresh.");
    } finally {
      setRefreshing(false);
    }
  }

  function buildPatch(): ChatSettingsPatch | null {
    if (!settings || !draft) return null;
    const patch: ChatSettingsPatch = {};
    const slowWait = Number.parseInt(draft.slowWait, 10);
    const followerMinutes = Number.parseInt(draft.followerMinutes, 10);
    if (draft.slowMode !== settings.slowMode) patch.slowMode = draft.slowMode;
    // Twitch only takes a duration together with its mode switched on.
    if (draft.slowMode && (patch.slowMode === true || slowWait !== settings.slowModeWaitSeconds)) {
      patch.slowMode = true;
      patch.slowModeWaitSeconds = slowWait;
    }
    if (draft.followerMode !== settings.followerMode) patch.followerMode = draft.followerMode;
    if (draft.followerMode && (patch.followerMode === true || followerMinutes !== settings.followerModeDurationMinutes)) {
      patch.followerMode = true;
      patch.followerModeDurationMinutes = followerMinutes;
    }
    if (draft.subscriberMode !== settings.subscriberMode) patch.subscriberMode = draft.subscriberMode;
    if (draft.emoteMode !== settings.emoteMode) patch.emoteMode = draft.emoteMode;
    if (draft.uniqueChatMode !== settings.uniqueChatMode) patch.uniqueChatMode = draft.uniqueChatMode;
    return patch;
  }

  async function save(): Promise<string | null> {
    const patch = buildPatch();
    if (!patch || Object.keys(patch).length === 0) {
      // The draft can still differ from the last baseline after a read-back
      // that already matches it. That is saved, not an empty edit.
      if (draft && !draftsEqual(draft, baseline)) {
        setBaseline({ ...draft });
        setError(null);
        setSaved(true);
        return null;
      }
      const message = "Nothing changed yet.";
      setError(message);
      return message;
    }
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api()?.updateChatSettings(patch);
      if (draft) setBaseline({ ...draft });
      setSaved(true);
      return null;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Chat settings were not saved.";
      setError(message);
      return message;
    } finally {
      setBusy(false);
    }
  }

  const leave = useUnsavedLeave({
    dirty,
    onSave: () => saveOrThrow(save),
  });

  function discard(): void {
    setDraft(baseline);
    setError(null);
  }

  const disabled = !canManage || busy || !draft;
  return (
    <aside className="chat-settings" data-testid="chat-settings" aria-label="Chat settings">
      <UnsavedChangesBar
        dirty={dirty}
        saving={busy}
        suspendShortcut={leave.promptOpen}
        error={error}
        onSave={() => saveOrThrow(save)}
        onDiscard={discard}
      />
      <header>
        <h2>Chat settings</h2>
        <span className="private-tag">Private</span>
        <button type="button" className="ghost pane-refresh" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </header>
      {!canManage ? (
        <p className="count">Log in again to change slow mode and the other chat settings from here.</p>
      ) : null}
      {settings === null || draft === null ? (
        <p className="count">Chat settings have not loaded yet.</p>
      ) : (
        <>
          <label className="settings-row">
            <input
              type="checkbox"
              checked={draft.slowMode}
              disabled={disabled}
              onChange={(event) => setDraft({ ...draft, slowMode: event.target.checked })}
            />
            <span>Slow mode</span>
            <input
              type="number"
              className="settings-number"
              min={SLOW_WAIT_MIN_SECONDS}
              max={SLOW_WAIT_MAX_SECONDS}
              value={draft.slowWait}
              disabled={disabled || !draft.slowMode}
              aria-label="Slow mode wait, seconds"
              onChange={(event) => setDraft({ ...draft, slowWait: event.target.value })}
            />
            <span className="settings-unit">seconds between messages</span>
          </label>
          <label className="settings-row">
            <input
              type="checkbox"
              checked={draft.followerMode}
              disabled={disabled}
              onChange={(event) => setDraft({ ...draft, followerMode: event.target.checked })}
            />
            <span>Follower-only</span>
            <input
              type="number"
              className="settings-number"
              min={0}
              max={FOLLOWER_DURATION_MAX_MINUTES}
              value={draft.followerMinutes}
              disabled={disabled || !draft.followerMode}
              aria-label="Minimum follow time, minutes"
              onChange={(event) => setDraft({ ...draft, followerMinutes: event.target.value })}
            />
            <span className="settings-unit">minutes followed first (0 = any follower)</span>
          </label>
          <label className="settings-row">
            <input
              type="checkbox"
              checked={draft.subscriberMode}
              disabled={disabled}
              onChange={(event) => setDraft({ ...draft, subscriberMode: event.target.checked })}
            />
            <span>Subscriber-only</span>
          </label>
          <label className="settings-row">
            <input
              type="checkbox"
              checked={draft.emoteMode}
              disabled={disabled}
              onChange={(event) => setDraft({ ...draft, emoteMode: event.target.checked })}
            />
            <span>Emote-only</span>
          </label>
          <label className="settings-row">
            <input
              type="checkbox"
              checked={draft.uniqueChatMode}
              disabled={disabled}
              onChange={(event) => setDraft({ ...draft, uniqueChatMode: event.target.checked })}
            />
            <span>Unique chat (no repeated messages)</span>
          </label>
          {settings.nonModeratorChatDelay ? (
            <p className="count">
              Chat delay for non-moderators is on ({settings.nonModeratorChatDelaySeconds ?? "?"}s). That one is set in Twitch's
              dashboard.
            </p>
          ) : null}
          <div className="settings-save">
            <button type="button" className="primary" disabled={disabled} onClick={() => void save()}>
              Save chat settings
            </button>
            {saved && !error ? <span className="count">Saved — showing what Twitch reports now.</span> : null}
          </div>
        </>
      )}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {leave.dialog}
    </aside>
  );
}
