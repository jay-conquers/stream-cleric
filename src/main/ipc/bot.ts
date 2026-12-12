import type { WindowIpc } from "./types";
import { guard, handled } from "./guard";

/** Bot commands, timers, hooks, the link, and the bot YouTube login. */
export function registerBotIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:bot-state", () => runtime.botState());
  on("app:bot-login", () => runtime.botLogin());
  on("app:bot-logout", () => runtime.botLogout());
  on("app:bot-command", (command) => runtime.botSaveCommand(command));
  ipc.handle("app:bot-command-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing command.");
      return runtime.botDeleteCommand(id);
    }),
  );
  on("app:bot-timer", (timer) => runtime.botSaveTimer(timer));
  ipc.handle("app:bot-timer-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing timer.");
      return runtime.botDeleteTimer(id);
    }),
  );
  on("app:bot-filters", (filters) => runtime.botSaveFilters(filters));
  on("app:blocked-words", () => runtime.syncBlockedWords());
  on("app:blocked-words-save", (input) => runtime.saveBlockedWords(input));
  on("app:bot-extras", (patch) => runtime.botSaveExtras(patch));
  on("app:bot-hook", (hook) => runtime.botSaveHook(hook));
  ipc.handle("app:bot-hook-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing hook.");
      return runtime.botDeleteHook(id);
    }),
  );
  ipc.handle("app:bot-hook-test", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing hook.");
      return runtime.botTestHook(id);
    }),
  );
  ipc.handle("app:bot-import-se", (_event, jwt: unknown) =>
    guard(() => {
      if (jwt !== undefined && jwt !== null && typeof jwt !== "string") throw new Error("Paste the StreamElements JWT.");
      return runtime.botImportSe(typeof jwt === "string" ? jwt : "");
    }),
  );
  on("app:bot-import-json", (payload) => runtime.botImportJson(payload));
  on("app:bot-link", () => runtime.botLink());
  on("app:bot-link-save", (patch) => runtime.saveBotLink(patch));
  on("app:bot-export", () => runtime.botExport());
  on("app:bot-youtube-login", () => runtime.botYoutubeLogin());
  on("app:bot-youtube-logout", () => runtime.botYoutubeLogout());
  on("app:bot-youtube-cancel", () => runtime.botYoutubeCancel());
  on("app:bot-accounts", (patch) => runtime.botSaveAccounts(patch));
  on("app:bot-google-client", (patch) => runtime.botSaveGoogleClient(patch));
}
