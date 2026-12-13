import { allows, api } from "../../api";
import { NOTICE_LABELS, type NoticeKind } from "../../../shared/feed-toggles";
import { playChatChime } from "../../chat-sound";
import { AlertOutputPicker } from "../AlertOutputPicker";
import { CheckRow } from "../CheckRow";
import { OverlayJump } from "../OverlayJump";
import { Field } from "./fields";
import { useSettingsView } from "./settings-context";
import { SettingsSection } from "./fields";

export function ChatSection() {
  const vm = useSettingsView();
  const { alert, feed, onOpenOverlay, setEmote, setError, setNotice, stageAlert, twitchOn, updateAlert, youtubeOn } = vm;
  return (
    <SettingsSection id="chat">
              <h4>Emotes</h4>
              <CheckRow
                id="settings-emote-extra"
                checked={feed.emotes.bttv && feed.emotes.ffz && feed.emotes.seventv}
                onChange={(checked) => {
                  setEmote("bttv", checked);
                  setEmote("ffz", checked);
                  setEmote("seventv", checked);
                }}
              >
                Extra emotes
              </CheckRow>
              <details className="more-disclosure">
                <summary>Choose which</summary>
                <CheckRow id="settings-emote-bttv" setting="feed.emotes.bttv" checked={feed.emotes.bttv} onChange={(checked) => setEmote("bttv", checked)}>
                  BetterTTV
                </CheckRow>
                <CheckRow id="settings-emote-ffz" setting="feed.emotes.ffz" checked={feed.emotes.ffz} onChange={(checked) => setEmote("ffz", checked)}>
                  FrankerFaceZ
                </CheckRow>
                <CheckRow id="settings-emote-seventv" setting="feed.emotes.seventv" checked={feed.emotes.seventv} onChange={(checked) => setEmote("seventv", checked)}>
                  7TV
                </CheckRow>
              </details>

              <h4>Notices</h4>
              {noticeGroups(twitchOn, youtubeOn).map((group) => (
                <div key={group.label} className="toggle-grid" data-notice-group={group.label}>
                  <h4>{group.label}</h4>
                  {group.items.map((item) => (
                    <CheckRow
                      key={item.key}
                      id={`settings-notice-${item.key}`}
                      setting={`feed.notices.${item.key}`}
                      checked={feed.notices[item.key]}
                      onChange={(checked) => setNotice(item.key, checked)}
                    >
                      {item.label}
                    </CheckRow>
                  ))}
                </div>
              ))}

              <div data-testid="settings-block-alerts">
              <h4>Message sound</h4>
              <p className="count" data-setting="chatAlert.soundPath" data-testid="settings-sound-path">
                {alert.soundPath ? alert.soundPath : "Using the built-in chime."}
              </p>
              <CheckRow
                id="settings-alert-enabled"
                setting="chatAlert.enabled"
                checked={alert.enabled}
                onChange={(checked) => updateAlert({ enabled: checked })}
              >
                Play a sound for new messages
              </CheckRow>
              {alert.enabled ? (
              <>
              <CheckRow
                id="settings-alert-notices"
                setting="chatAlert.notices"
                checked={alert.notices}
                onChange={(checked) => updateAlert({ notices: checked })}
              >
                Also play for follows, subs, and raids
              </CheckRow>
              <p className="form-note">Chat beep volume is on Overlay → Audio.</p>
              <OverlayJump pane="audio" testId="open-overlay-audio" onOpen={onOpenOverlay}>
                Open Overlay → Audio
              </OverlayJump>
              <Field id="settings-alert-cooldown" label="Cooldown (seconds)">
                <input
                  id="settings-alert-cooldown"
                  data-setting="chatAlert.cooldownMs"
                  inputMode="decimal"
                  value={String(alert.cooldownMs / 1000)}
                  onChange={(event) => {
                    const seconds = Number(event.target.value);
                    if (!Number.isFinite(seconds)) return;
                    stageAlert({ cooldownMs: Math.round(seconds * 1000) });
                  }}
                />
              </Field>
              <AlertOutputPicker
                deviceId={alert.outputDeviceId}
                onDeviceId={(outputDeviceId) => updateAlert({ outputDeviceId })}
                onTest={(outputDeviceId) => {
                  void playChatChime({
                    volume: alert.volume,
                    soundPath: alert.soundPath,
                    outputDeviceId,
                    readFile: (filePath) => api()?.readChatSound(filePath) ?? Promise.resolve(null),
                  });
                }}
              />
              <p className="count">{alert.soundPath ? "Custom sound selected." : "Using the built-in chime."}</p>
              <div className="form-actions">
                {allows(api()?.capabilities, "filePicker") ? (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      void api()
                        ?.pickChatSound()
                        .then((file) => {
                          if (file) updateAlert({ soundPath: file });
                        })
                        .catch((err: unknown) => {
                          setError(err instanceof Error ? err.message : "That sound could not be used.");
                        });
                    }}
                  >
                    Choose sound
                  </button>
                ) : null}
                {alert.soundPath ? (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => updateAlert({ soundPath: "" })}
                  >
                    Use built-in chime
                  </button>
                ) : null}
              </div>
              </>
              ) : null}
              </div>
    </SettingsSection>
  );
}

const TWITCH_NOTICES = ["sub", "resub", "subgift", "raid", "cheer", "follow", "watch-streak", "mod-anniversary", "redemption"] as const;
const YOUTUBE_NOTICES = ["superchat", "supersticker", "membership", "gifted-membership", "milestone"] as const;
const EITHER_NOTICES = ["stream-online", "stream-offline"] as const;

function noticeGroups(twitchOn: boolean, youtubeOn: boolean): { label: string; items: { key: NoticeKind; label: string }[] }[] {
  const byKey = new Map(NOTICE_LABELS.map((item) => [item.key, item]));
  const take = (keys: readonly NoticeKind[]) => keys.flatMap((key) => {
    const item = byKey.get(key);
    return item ? [item] : [];
  });
  const groups = [
    twitchOn ? { label: "Twitch", items: take(TWITCH_NOTICES) } : null,
    youtubeOn ? { label: "YouTube", items: take(YOUTUBE_NOTICES) } : null,
    { label: "Either", items: take(EITHER_NOTICES) },
  ];
  return groups.filter((group): group is { label: string; items: { key: NoticeKind; label: string }[] } => group !== null && group.items.length > 0);
}
