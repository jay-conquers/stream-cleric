import { useState } from "react";
import { api } from "../api";
import { draftsEqual } from "../draft-equal";
import {
  FOLLOWER_DURATION_MAX_MINUTES,
  FOLLOWER_DURATION_MIN_MINUTES,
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

/** A whole number typed into a settings box, or null for anything else (blank included). */
function parseWholeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return Number.isInteger(value) ? value : null;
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

  /**
   * Field-level problems with the draft's numeric boxes, named by field.
   * Checked before any patch is built, so a cleared or mistyped box can
   * never turn into a NaN (or out-of-range) value in the patch — the save
   * stops here with the specific problem instead of a generic failure
   * from downstream validation.
   */
  function draftProblem(): string | null {
    if (!draft) return null;
    if (draft.slowMode) {
      const slowWait = parseWholeNumber(draft.slowWait);
      if (slowWait === null || slowWait < SLOW_WAIT_MIN_SECONDS || slowWait > SLOW_WAIT_MAX_SECONDS) {
        return `Slow mode wait needs a whole number from ${SLOW_WAIT_MIN_SECONDS} to ${SLOW_WAIT_MAX_SECONDS} seconds.`;
      }
    }
    if (draft.followerMode) {
      const followerMinutes = parseWholeNumber(draft.followerMinutes);
      if (followerMinutes === null || followerMinutes < FOLLOWER_DURATION_MIN_MINUTES || followerMinutes > FOLLOWER_DURATION_MAX_MINUTES) {
        return `Minimum follow time needs a whole number from ${FOLLOWER_DURATION_MIN_MINUTES} to ${FOLLOWER_DURATION_MAX_MINUTES} minutes.`;
      }
    }
    return null;
  }

  function buildPatch(): ChatSettingsPatch | null {
    if (!settings || !draft || !baseline) return null;
    // Diff against the baseline — what the user saw when they started
    // editing — never against the latest read-back. A read-back can move
    // under a dirty draft (another moderator changing Twitch directly);
    // a field the user never touched must not be patched back to its old
    // value just because the read-back now differs from the draft.
    const patch: ChatSettingsPatch = {};
    const slowWait = parseWholeNumber(draft.slowWait);
    const baselineSlowWait = parseWholeNumber(baseline.slowWait);
    const followerMinutes = parseWholeNumber(draft.followerMinutes);
    const baselineFollowerMinutes = parseWholeNumber(baseline.followerMinutes);
    if (draft.slowMode !== baseline.slowMode) patch.slowMode = draft.slowMode;
    // Twitch only takes a duration together with its mode switched on.
    if (draft.slowMode && slowWait !== null && (patch.slowMode === true || slowWait !== baselineSlowWait)) {
      patch.slowMode = true;
      patch.slowModeWaitSeconds = slowWait;
    }
    if (draft.followerMode !== baseline.followerMode) patch.followerMode = draft.followerMode;
    if (draft.followerMode && followerMinutes !== null && (patch.followerMode === true || followerMinutes !== baselineFollowerMinutes)) {
      patch.followerMode = true;
      patch.followerModeDurationMinutes = followerMinutes;
    }
    if (draft.subscriberMode !== baseline.subscriberMode) patch.subscriberMode = draft.subscriberMode;
    if (draft.emoteMode !== baseline.emoteMode) patch.emoteMode = draft.emoteMode;
    if (draft.uniqueChatMode !== baseline.uniqueChatMode) patch.uniqueChatMode = draft.uniqueChatMode;
    // Drop anything Twitch already reports: a read-back that caught up
    // with the draft (the user, or someone else, set the same value)
    // needs no write for that field.
    if (patch.slowMode !== undefined && draft.slowMode === settings.slowMode) {
      if (!draft.slowMode || patch.slowModeWaitSeconds === undefined || patch.slowModeWaitSeconds === settings.slowModeWaitSeconds) {
        delete patch.slowMode;
        delete patch.slowModeWaitSeconds;
      }
    }
    if (patch.followerMode !== undefined && draft.followerMode === settings.followerMode) {
      if (!draft.followerMode || patch.followerModeDurationMinutes === undefined || patch.followerModeDurationMinutes === settings.followerModeDurationMinutes) {
        delete patch.followerMode;
        delete patch.followerModeDurationMinutes;
      }
    }
    if (patch.subscriberMode !== undefined && draft.subscriberMode === settings.subscriberMode) delete patch.subscriberMode;
    if (patch.emoteMode !== undefined && draft.emoteMode === settings.emoteMode) delete patch.emoteMode;
    if (patch.uniqueChatMode !== undefined && draft.uniqueChatMode === settings.uniqueChatMode) delete patch.uniqueChatMode;
    return patch;
  }

  async function save(): Promise<string | null> {
    const problem = draftProblem();
    if (problem) {
      setError(problem);
      return problem;
    }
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
