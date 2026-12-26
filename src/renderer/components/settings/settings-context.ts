import { createContext, useContext, type Dispatch, type SetStateAction } from "react";
import type { BotSnapshot, SettingsPatch } from "../../../shared/api";
import type { Appearance } from "../../../shared/appearance";
import type { UpdateScreen } from "../../../shared/app-update";
import type { ChatAlertSettings } from "../../../shared/chat-alert";
import type { FeedToggles, NoticeKind } from "../../../shared/feed-toggles";
import type { KickDeskState } from "../../../shared/kick/desk-state";
import type { ObsConnectionPublic } from "../../../shared/obs-connection";
import type { OptionalCountNotices } from "../../../shared/optional-counts";
import type { AuthState, ConnectionStatus, Settings } from "../../../shared/types";
import type { YoutubeDeskState } from "../../../shared/youtube/desk-state";
import type { SettingsFocus, SettingsFormDraft, SettingsSectionId } from "../../settings-form";
import type { CountEditorNote, UploadsNote } from "../OptionalCountPrompt";
import type { OverlayFocus } from "../OverlayJump";

/**
 * The Settings screen's state and handlers, shared with the per-section
 * components under `components/settings/` through context instead of a
 * 60-prop hand-off. SettingsView owns the state and builds this object;
 * each section reads only the fields it renders.
 */
export interface SettingsViewModel {
  settings: Settings;
  auth: AuthState;
  status: ConnectionStatus;
  version: string;
  updateScreen: UpdateScreen | null;
  onSave: (patch: SettingsPatch) => Promise<void>;
  onLogin: () => void;
  onLogout: () => void;
  onOpenConsole: () => void;
  onUpdateAction?: (action: "check" | "download" | "restart" | "auto", on?: boolean) => void;
  onOpenRelease?: (url: string) => void;
  onAllowCount?: (which: "twitch" | "youtube") => void;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  countNotices: OptionalCountNotices;
  cipherAvailable: boolean;
  youtubeDesk: YoutubeDeskState | null;
  kickDesk: KickDeskState | null;
  onKickDeskChange?: (desk: KickDeskState) => void;
  clientId: string;
  setClientId: Dispatch<SetStateAction<string>>;
  channel: string;
  setChannel: Dispatch<SetStateAction<string>>;
  youtube: string;
  setYoutube: Dispatch<SetStateAction<string>>;
  kickUrl: string;
  setKickUrl: Dispatch<SetStateAction<string>>;
  kickSecret: string;
  setKickSecret: Dispatch<SetStateAction<string>>;
  kickClientId: string;
  setKickClientId: Dispatch<SetStateAction<string>>;
  kickClientSecret: string;
  setKickClientSecret: Dispatch<SetStateAction<string>>;
  port: string;
  setPort: Dispatch<SetStateAction<string>>;
  feed: FeedToggles;
  alert: ChatAlertSettings;
  error: string | null;
  twitchBotError: string | null;
  youtubeError: string | null;
  setError: Dispatch<SetStateAction<string | null>>;
  /** The field a settings deep link or an in-view "open" action names, so a folded credential renders its input. */
  focusTarget: SettingsFocus | null;
  saved: boolean;
  busy: boolean;
  botMode: "embedded" | "server";
  setBotMode: Dispatch<SetStateAction<"embedded" | "server">>;
  botUrl: string;
  setBotUrl: Dispatch<SetStateAction<string>>;
  botToken: string;
  setBotToken: Dispatch<SetStateAction<string>>;
  botTokenSet: boolean;
  /** True once a server URL is saved. The draft `botUrl` alone cannot say so. */
  botUrlSet: boolean;
  botNote: string | null;
  botSnap: BotSnapshot | null;
  setBotSnap: Dispatch<SetStateAction<BotSnapshot | null>>;
  obs: ObsConnectionPublic | null;
  twitchOn: boolean;
  youtubeOn: boolean;
  kickOn: boolean;
  rumbleOn: boolean;
  twitchCountNote: CountEditorNote | null;
  youtubeCountNote: CountEditorNote | null;
  /** The uploads prompt's state (#433): null when YouTube is not connected. */
  youtubeUploadsNote: UploadsNote | null;
  /** The explicit allow-uploads action. Only the prompt's button calls it. */
  onAllowUploads?: () => void;
  fieldError: (setting: string) => string | null;
  focusField: (section: SettingsSectionId, elementId: string) => void;
  stageDraft: (patch: Partial<SettingsFormDraft>) => void;
  stageAlert: (patch: Partial<ChatAlertSettings>) => void;
  updateAlert: (patch: Partial<ChatAlertSettings>) => void;
  setEmote: (key: keyof FeedToggles["emotes"], checked: boolean) => void;
  setNotice: (key: NoticeKind, checked: boolean) => void;
  changePlatform: (id: string, on: boolean) => Promise<void>;
  chooseAppearance: (value: Appearance) => Promise<void>;
  saveBotConnection: () => Promise<void>;
  saveObs: (patch: { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean }) => Promise<void>;
  connectTwitchBot: () => Promise<void>;
  logoutTwitchBot: () => Promise<void>;
  connectYoutubeChannel: () => Promise<void>;
  logoutYoutubeChannel: () => Promise<void>;
  connectYoutubeBot: () => Promise<void>;
  logoutYoutubeBot: () => Promise<void>;
  connectKick: () => Promise<void>;
}

const SettingsContext = createContext<SettingsViewModel | null>(null);

export const SettingsProvider = SettingsContext.Provider;

export function useSettingsView(): SettingsViewModel {
  const value = useContext(SettingsContext);
  if (!value) throw new Error("Settings section rendered outside SettingsView.");
  return value;
}
