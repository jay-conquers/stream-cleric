import { useEffect, useState } from "react";
import { brand } from "../../shared/brand";
import { plainIpcError } from "../../shared/ipc-error";
import { allows, api } from "../api";
import { CheckRow } from "./CheckRow";
import { ConfirmDialog } from "./ConfirmDialog";
import { SliderField } from "./SliderField";
import { overlayPageUrl } from "../../shared/overlay-address";
import {
  DEFAULT_VIDEO_PLACEMENT,
  MAX_SOUND_FILES,
  PLACEMENT_PRESETS,
  placementBox,
  redeemCooldownProblem,
  redeemPromptProblem,
  REDEEM_PROMPT_CLEAR_REFUSAL,
  REDEEM_PROMPT_MAX,
  type PlacementPreset,
  type RedeemMapping,
  type RedeemSnapshot,
  type RedeemWriteFields,
  type RewardRow,
  type VideoPlacement,
} from "../../shared/redeems";

function redeemQuietEmpty(state: RedeemSnapshot): boolean {
  const waiting = state.status === "Log in with Twitch to hear channel points." || state.status === "Twitch is off.";
  return waiting
    && state.overlayCount === 0
    && !state.staleOverlay
    && !state.scopeMissing
    && state.rewards.length === 0
    && state.hidden.length === 0
    && !state.queue.current
    && state.queue.pending.length === 0;
}

export function RedeemsView({
  state,
  onLogin,
}: {
  state: RedeemSnapshot;
  onLogin: () => void;
  /** Kept so callers can still pass the alerts page. The address itself is on Overlay. */
  alertsUrl?: string;
}) {
  const [selected, setSelected] = useState<string | null>(state.rewards[0] ? rowKey(state.rewards[0]) : null);
  const [actionError, setActionError] = useState("");
  const reward = selected == null ? null : (state.rewards.find((item) => rowKey(item) === selected) ?? null);

  useEffect(() => {
    reportRedeemError = setActionError;
    return () => {
      if (reportRedeemError === setActionError) reportRedeemError = () => undefined;
    };
  }, []);

  useEffect(() => {
    if (selected != null && !state.rewards.some((item) => rowKey(item) === selected)) setSelected(null);
  }, [state.rewards, selected]);

  return (
    <section className="redeems" data-testid="redeems">
      <header className="redeem-bar">
        <div>
          <h2>Channel points</h2>
          {redeemQuietEmpty(state) ? <p>Not on stream yet. Rewards show up after you log in.</p> : <p>{state.status}</p>}
        </div>
        <div className="form-actions">
          <button type="button" className="ghost" onClick={() => void run(() => api()!.refreshRedeems())}>
            Refresh
          </button>
          <button type="button" className="ghost" onClick={() => void run(() => api()!.skipAlert())}>
            Skip current
          </button>
          <button type="button" className="ghost" onClick={() => void run(() => api()!.clearAlerts())}>
            Clear queue
          </button>
        </div>
      </header>
      {actionError ? <p className="form-error" role="alert" data-testid="redeem-error">{actionError}</p> : null}
      {state.staleOverlay && (
        <div className="banner">
          <p>An overlay is still on an older build. It should reload itself. If the video still fills the screen, refresh the OBS browser source.</p>
        </div>
      )}
      {state.overlayCount === 0 && !redeemQuietEmpty(state) && (
        <div className="banner" data-testid="overlay-banner">
          <p>Not on stream yet.</p>
        </div>
      )}
      {state.scopeMissing && (
        <div className="banner">
          <p>Reconnect Twitch to read channel point rewards. Chat and moderation keep working until you do.</p>
          <button type="button" onClick={onLogin}>
            Log in again
          </button>
        </div>
      )}
      {redeemQuietEmpty(state) ? null : <p className="queue-line">
        {state.overlayCount === 0
          ? "No overlay connected"
          : `${state.overlayCount} overlay${state.overlayCount === 1 ? "" : "s"} connected · ${state.overlayVersion} ${state.overlayHash}`}
        {" · "}
        {state.queue.current
          ? `Playing ${state.queue.current.title} for ${state.queue.current.userName}`
          : "Nothing playing"}
        {state.queue.pending.length > 0 ? ` · ${state.queue.pending.length} waiting` : ""}
      </p>}
      <div className="redeem-grid">
        <div className="reward-column">
          <CreateReward canManage={state.canManage} />
          <ul className="reward-list">
            {state.rewards.length === 0 && !redeemQuietEmpty(state) && <li className="count">No rewards loaded yet.</li>}
            {state.rewards.map((item) => (
              <li key={rowKey(item)}>
                <button
                  type="button"
                  className={reward && rowKey(reward) === rowKey(item) ? "reward on" : "reward"}
                  onClick={() => setSelected(rowKey(item))}
                >
                  <strong>{item.title}</strong>
                  <span>
                    {item.cost > 0 ? `${item.cost} pts` : "Not on Twitch yet"}
                    {item.manageable ? ` · ${brand.displayName}` : ""}
                    {item.mapping.action === "sound" && (item.mapping.filePaths?.length ?? 0) > 1
                      ? ` · ${item.mapping.filePaths?.length} sounds`
                      : item.mapping.action !== "none"
                        ? ` · ${item.mapping.action}`
                        : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {state.hidden.length > 0 && (
            <div className="hidden-rewards">
              <p className="count">Hidden from this list. Show again puts the row back. Twitch is unchanged.</p>
              <ul className="reward-list">
                {state.hidden.map((item) => (
                  <li key={item.id}>
                    <span>{item.title}</span>
                    <button type="button" className="ghost" onClick={() => void run(() => api()!.restoreHiddenReward(item.id))}>
                      Show again
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {reward ? (
          <RewardEditor
            key={reward.id || reward.title}
            reward={reward}
            canManage={state.canManage}
            soundFolder={state.soundFolder}
            overlayCount={state.overlayCount}
            overlayUrl={state.overlayUrl}
          />
        ) : redeemQuietEmpty(state) ? null : (
          <p className="count">Rewards show up here after you log in, or after you import them from Settings.</p>
        )}
      </div>
    </section>
  );
}

function RewardEditor({
  reward,
  canManage,
  soundFolder,
  overlayCount,
  overlayUrl,
}: {
  reward: RewardRow;
  canManage: boolean;
  soundFolder: string;
  overlayCount: number;
  overlayUrl: string;
}) {
  const [mapping, setMapping] = useState<RedeemMapping>(reward.mapping);
  const [title, setTitle] = useState(reward.title);
  const [cost, setCost] = useState(String(reward.cost || ""));
  const [twitchEnabled, setTwitchEnabled] = useState(reward.enabledOnTwitch);
  const [prompt, setPrompt] = useState(reward.prompt);
  const [cooldown, setCooldown] = useState(reward.cooldownSec > 0 ? String(reward.cooldownSec) : "");
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    setMapping(reward.mapping);
    setTitle(reward.title);
    setCost(String(reward.cost || ""));
    setTwitchEnabled(reward.enabledOnTwitch);
    setPrompt(reward.prompt);
    setCooldown(reward.cooldownSec > 0 ? String(reward.cooldownSec) : "");
  }, [reward]);

  const seconds = mapping.maxDurationMs ? String(Math.round(mapping.maxDurationMs / 1000)) : "";

  return (
    <form
      className="reward-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => api()!.saveRedeem(mapping));
      }}
    >
      <h3>{reward.title}</h3>
      {error && <p className="form-error">{error}</p>}
      <label>
        Action
        <select
          value={mapping.action}
          onChange={(event) => {
            const action = event.target.value as RedeemMapping["action"];
            setMapping({
              ...mapping,
              action,
              ...(action === "sound" ? {} : { filePaths: [] }),
            });
          }}
        >
          <option value="none">Do nothing</option>
          <option value="video">Play video</option>
          <option value="sound">Play sound</option>
          <option value="tts">Read their message</option>
        </select>
      </label>
      {mapping.action === "tts" ? (
        <p className="form-note">The viewer's text input is read aloud. The reward needs a text field on Twitch.</p>
      ) : mapping.action === "sound" ? (
        <SoundFileFields
          mapping={mapping}
          soundFolder={soundFolder}
          onChange={setMapping}
          onError={setError}
        />
      ) : (
      <label>
        File
        <span className="file-row">
          <input
            value={mapping.filePath}
            placeholder="Choose a file"
            onChange={(event) => setMapping({ ...mapping, filePath: event.target.value })}
          />
          {allows(api()?.capabilities, "filePicker") ? (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                void api()
                  ?.pickMediaFile("video")
                  .then((file) => {
                    if (file) setMapping((current) => ({ ...current, filePath: file, filePaths: [] }));
                  })
                  .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not open a file."));
              }}
            >
              Browse
            </button>
          ) : null}
        </span>
      </label>
      )}
      {mapping.action === "video" && (
        <PlacementControls
          placement={mapping.placement ?? DEFAULT_VIDEO_PLACEMENT}
          onChange={(placement) => setMapping({ ...mapping, placement })}
        />
      )}
      <SliderField label={`Volume ${mapping.volume}`} min={0} max={100} value={String(mapping.volume)} showValue={false} onDraft={(next) => setMapping({ ...mapping, volume: Number(next) })} />
      <label>
        Max seconds
        <input
          value={seconds}
          inputMode="numeric"
          placeholder="Play the whole file"
          onChange={(event) => {
            const digits = event.target.value.replace(/[^\d]/g, "");
            setMapping({
              ...mapping,
              maxDurationMs: digits ? Number(digits) * 1000 : null,
            });
          }}
        />
      </label>
      <CheckRow checked={mapping.enabled} onChange={(enabled) => setMapping({ ...mapping, enabled })}>
        Enabled
      </CheckRow>
      <div className="form-actions">
        <button className="primary" type="submit">
          Save mapping
        </button>
        <button
          className="ghost"
          type="button"
          onClick={() => {
            if (overlayCount === 0) {
              reportRedeemError(`No overlay connected - add the OBS browser source (${overlayPageUrl(overlayUrl, "/overlay")}). The test stays queued and plays when OBS connects.`);
            }
            void run(() => api()!.testRedeem(reward.id, mapping));
          }}
        >
          Test
        </button>
      </div>
      {reward.manageable && (
        <div className="twitch-edit">
          <h3>Twitch reward</h3>
          <p className="count">{brand.displayName} created this reward, so it can edit the title, cost, prompt, cooldown, and enabled flag.</p>
          <label>
            Title
            <input value={title} maxLength={45} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label>
            Cost
            <input value={cost} inputMode="numeric" onChange={(event) => setCost(event.target.value.replace(/[^\d]/g, ""))} />
          </label>
          <label>
            Prompt
            <input
              value={prompt}
              maxLength={REDEEM_PROMPT_MAX}
              placeholder="Shown when the viewer redeems"
              onChange={(event) => setPrompt(event.target.value)}
            />
          </label>
          <p className="count">
            Shown when the reward asks the viewer for input. Turn that on for the reward on Twitch.
            {" "}Twitch keeps the current prompt when an edit leaves it empty.
          </p>
          <label>
            Cooldown seconds
            <input
              value={cooldown}
              inputMode="numeric"
              placeholder="0 turns it off"
              onChange={(event) => setCooldown(event.target.value.replace(/[^\d]/g, ""))}
            />
          </label>
          <CheckRow checked={twitchEnabled} onChange={setTwitchEnabled}>
            Enabled on Twitch
          </CheckRow>
          <button
            type="button"
            className="primary"
            disabled={!canManage}
            onClick={() =>
              void run(() => {
                const patch: RedeemWriteFields = { title, cost: Number(cost), enabled: twitchEnabled };
                const nextPrompt = prompt.trim();
                if (nextPrompt !== reward.prompt.trim()) {
                  if (!nextPrompt) throw new Error(REDEEM_PROMPT_CLEAR_REFUSAL);
                  const problem = redeemPromptProblem(nextPrompt);
                  if (problem) throw new Error(problem);
                  patch.prompt = nextPrompt;
                }
                const nextCooldown = cooldownField(cooldown);
                if (nextCooldown !== reward.cooldownSec) patch.cooldownSec = nextCooldown;
                return api()!.updateReward(reward.id, patch);
              })
            }
          >
            Update on Twitch
          </button>
        </div>
      )}
      {!reward.manageable && reward.id && (
        <p className="count">Another app created this reward. {brand.displayName} can play it, and will not change it on Twitch.</p>
      )}
      {!reward.manageable && (
        <p className="count">
          {DELETE_APP_ONLY}
          {reward.id ? ` ${DELETE_STAYS_HIDDEN}` : ""}
        </p>
      )}
      <button
        type="button"
        className="danger"
        disabled={reward.manageable && !canManage}
        onClick={() => setConfirmingDelete(true)}
      >
        Delete
      </button>
      {confirmingDelete ? (
        <ConfirmDialog
          title={deleteConfirm(reward)}
          confirmLabel="Delete"
          danger
          onConfirm={() => {
            setConfirmingDelete(false);
            void run(() => api()!.deleteReward(reward.id, reward.title));
          }}
          onCancel={() => setConfirmingDelete(false)}
        />
      ) : null}
    </form>
  );
}

function SoundFileFields({
  mapping,
  soundFolder,
  onChange,
  onError,
}: {
  mapping: RedeemMapping;
  soundFolder: string;
  onChange: (mapping: RedeemMapping) => void;
  onError: (message: string) => void;
}) {
  const rows = soundRows(mapping);
  const update = (next: string[]) => onChange(withSoundRows(mapping, next));
  return (
    <div className="sound-files" data-testid="sound-files">
      <span>Sounds</span>
      <p className="form-note">Each redeem plays one of these at random.</p>
      {rows.map((file, index) => (
        <span className="file-row" key={index}>
          <input
            value={file}
            aria-label={`Sound ${index + 1}`}
            placeholder={soundFolder}
            onChange={(event) => {
              const next = rows.slice();
              next[index] = event.target.value;
              update(next);
            }}
          />
          {allows(api()?.capabilities, "filePicker") ? (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                void api()
                  ?.pickMediaFile("sound")
                  .then((picked) => {
                    if (!picked) return;
                    const next = rows.slice();
                    next[index] = picked;
                    update(next);
                  })
                  .catch((err: unknown) => onError(err instanceof Error ? err.message : "Could not open a file."));
              }}
            >
              Browse
            </button>
          ) : null}
          {rows.length > 1 ? (
            <button
              type="button"
              className="ghost"
              aria-label={`Remove sound ${index + 1}`}
              onClick={() => update(rows.filter((_, item) => item !== index))}
            >
              Remove
            </button>
          ) : null}
        </span>
      ))}
      <div className="sound-file-actions">
        <button
          type="button"
          className="ghost"
          data-testid="add-sound"
          disabled={rows.length >= MAX_SOUND_FILES}
          onClick={() => update([...rows, ""])}
        >
          Add sound
        </button>
      </div>
    </div>
  );
}

/** Rows shown in the editor. A saved single file has no `filePaths`. */
function soundRows(mapping: RedeemMapping): string[] {
  if (mapping.filePaths && mapping.filePaths.length > 0) return [...mapping.filePaths];
  return [mapping.filePath];
}

/**
 * Keep every row, including a blank one the user just added.
 * `filePaths: []` clears a saved pool so Test does not keep playing removed files.
 */
function withSoundRows(mapping: RedeemMapping, rows: string[]): RedeemMapping {
  const next = rows.length > 0 ? rows : [""];
  const first = next.map((row) => row.trim()).find((row) => row.length > 0) ?? "";
  return {
    ...mapping,
    filePath: next.length === 1 ? (next[0] ?? "") : first,
    filePaths: next.length > 1 ? next : [],
  };
}

const DELETE_APP_ONLY = "This deletes the redeem from the app only, not from Twitch or the platform it came from.";
const DELETE_STAYS_HIDDEN = "It stays off this list after a refresh. Show again brings it back.";

function deleteConfirm(reward: RewardRow): string {
  if (reward.manageable && reward.id) return `Delete “${reward.title}” on Twitch and from the app?`;
  if (reward.id) return `Delete “${reward.title}” from the app only, not from Twitch or the platform it came from. ${DELETE_STAYS_HIDDEN}`;
  return `Delete “${reward.title}” from the app only, not from Twitch or the platform it came from.`;
}

function rowKey(reward: RewardRow): string {
  return reward.id || `title:${reward.title}`;
}

const PRESET_LABELS: Record<PlacementPreset, string> = {
  center: "Center",
  "top-left": "Top-left",
  top: "Top",
  "top-right": "Top-right",
  left: "Left",
  right: "Right",
  "bottom-left": "Bottom-left",
  bottom: "Bottom",
  "bottom-right": "Bottom-right",
  custom: "Custom",
};

export function PlacementControls({
  placement,
  onChange,
}: {
  placement: VideoPlacement;
  onChange: (placement: VideoPlacement) => void;
}) {
  const box = placementBox(placement);
  return (
    <div className="placement">
      <label>
        Position
        <select
          value={placement.preset}
          onChange={(event) => onChange({ ...placement, preset: event.target.value as PlacementPreset })}
        >
          {PLACEMENT_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {PRESET_LABELS[preset]}
            </option>
          ))}
        </select>
      </label>
      <SliderField label={`Size ${placement.sizePercent}% of overlay width`} min={10} max={100} value={String(placement.sizePercent)} showValue={false} onDraft={(next) => onChange({ ...placement, sizePercent: Number(next) })} />
      {placement.preset !== "custom" && placement.preset !== "center" && (
        <SliderField label={`Edge margin ${placement.marginPercent}%`} min={0} max={20} step={0.5} value={String(placement.marginPercent)} showValue={false} onDraft={(next) => onChange({ ...placement, marginPercent: Number(next) })} />
      )}
      {placement.preset === "custom" && (
        <div className="custom-offset">
          <label>
            X
            <input
              value={String(placement.customX)}
              onChange={(event) => onChange({ ...placement, customX: Number(event.target.value) || 0 })}
            />
          </label>
          <label>
            Y
            <input
              value={String(placement.customY)}
              onChange={(event) => onChange({ ...placement, customY: Number(event.target.value) || 0 })}
            />
          </label>
          <label>
            Units
            <select
              value={placement.customUnit}
              onChange={(event) =>
                onChange({ ...placement, customUnit: event.target.value === "px" ? "px" : "percent" })
              }
            >
              <option value="percent">Percent</option>
              <option value="px">Pixels</option>
            </select>
          </label>
        </div>
      )}
      <div className="placement-preview" aria-hidden="true">
        <div
          className="placement-video"
          style={{
            left: `${(box.left / 1920) * 100}%`,
            top: `${(box.top / 1080) * 100}%`,
            width: `${(box.width / 1920) * 100}%`,
            height: `${(box.height / 1080) * 100}%`,
          }}
        />
      </div>
      <p className="count">Preview uses a 16:9 stand-in. The overlay keeps the file's real aspect.</p>
    </div>
  );
}

function CreateReward({ canManage }: { canManage: boolean }) {
  const [title, setTitle] = useState("");
  const [cost, setCost] = useState("100");
  const [prompt, setPrompt] = useState("");
  const [cooldown, setCooldown] = useState("");
  if (!canManage) return null;
  return (
    <form
      className="create-reward"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          const nextPrompt = prompt.trim();
          const problem = redeemPromptProblem(nextPrompt);
          if (problem) throw new Error(problem);
          const cooldownSec = cooldownField(cooldown);
          await api()!.createReward(title, Number(cost), {
            ...(nextPrompt ? { prompt: nextPrompt } : {}),
            ...(cooldownSec > 0 ? { cooldownSec } : {}),
          });
          setTitle("");
          setPrompt("");
          setCooldown("");
        });
      }}
    >
        <h3>Create a channel point reward</h3>
      <div className="create-reward-fields">
        <label>
          Reward name
          <input value={title} placeholder="Reward name" maxLength={45} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label>
          Cost
          <input
            value={cost}
            inputMode="numeric"
            aria-label="Point cost"
            onChange={(event) => setCost(event.target.value.replace(/[^\d]/g, ""))}
          />
        </label>
        <label>
          Prompt
          <input
            value={prompt}
            maxLength={REDEEM_PROMPT_MAX}
            placeholder="Shown when the viewer redeems"
            onChange={(event) => setPrompt(event.target.value)}
          />
        </label>
        <label>
          Cooldown seconds
          <input
            value={cooldown}
            inputMode="numeric"
            placeholder="0 turns it off"
            onChange={(event) => setCooldown(event.target.value.replace(/[^\d]/g, ""))}
          />
        </label>
      </div>
      <p className="count">0 cooldown and a blank prompt are the Twitch defaults. A blank prompt is allowed on a new reward; an edit cannot clear one.</p>
      <button className="primary" type="submit">
        Create
      </button>
    </form>
  );
}

/** A cooldown field: blank or 0 is off, otherwise a whole number within the shared bound. */
function cooldownField(value: string): number {
  const text = value.trim();
  const seconds = text ? Number(text) : 0;
  const problem = redeemCooldownProblem(seconds);
  if (problem) throw new Error(problem);
  return seconds;
}

let reportRedeemError: (message: string) => void = () => undefined;

function redeemFailure(err: unknown): string {
  const message = plainIpcError(err, "Could not save that reward.");
  if (/log in with twitch first/i.test(message)) return "Log in with Twitch first.";
  return message;
}

async function run(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (err) {
    reportRedeemError(redeemFailure(err));
  }
}
