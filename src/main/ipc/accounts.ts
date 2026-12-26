import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Twitch, YouTube, and Kick sign-in, and the optional viewer-count permission. */
export function registerAccountIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:login", () => runtime.startLogin());
  on("app:allow-optional-count", async (which) => {
    if (which !== "twitch" && which !== "youtube") throw new Error("That count cannot be allowed.");
    return runtime.allowOptionalCount(which);
  });
  on("app:cancel-login", () => runtime.cancelLogin());
  on("app:logout", () => runtime.logout());
  on("app:youtube-desk", () => runtime.youtubeDeskState());
  on("app:youtube-connect", () => runtime.youtubeConnect());
  on("app:youtube-cancel", () => runtime.youtubeCancel());
  on("app:youtube-logout", () => runtime.youtubeLogout());
  on("app:youtube-allow-uploads", () => runtime.youtubeAllowUploads());
  on("app:kick-desk", () => runtime.kickDeskState());
  on("app:kick-connect", () => runtime.kickConnect());
  on("app:kick-cancel", () => runtime.kickCancel());
  on("app:kick-logout", () => runtime.kickLogout());
  on("app:kick-client", (patch) => runtime.kickSaveClient(patch));
  on("app:kick-relay", (patch) => runtime.kickSaveRelay(patch));
  on("app:rumble-desk", () => runtime.rumbleDeskState());
  on("app:rumble-api", (patch) => runtime.rumbleSaveApi(patch));
  on("app:rumble-clear", () => runtime.rumbleClearApi());
}
