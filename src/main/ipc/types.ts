import type { Dialog, IpcMain, Shell } from "electron";
import type { Runtime } from "../runtime";
import type { createUpdateSession } from "../update-session";

type UpdateSession = ReturnType<typeof createUpdateSession>;

/**
 * Electron values the window file already owns. The channel modules receive
 * them so they do not import Electron themselves.
 */
export interface WindowIpc {
  ipc: IpcMain;
  dialog: Dialog;
  shell: Shell;
  runtime: Runtime;
  requireUpdates: () => UpdateSession;
}
