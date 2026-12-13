import type { IpcMain, WebContents } from "electron";
import { redactError } from "../../shared/redact";

/** Turns a thrown error into the sentence the window already shows. */
export async function guard<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new Error(redactError(err));
  }
}

/** The slice of an IPC event the sender check reads. */
export interface IpcSender {
  sender: WebContents;
}

type SenderCheck = (event: IpcSender) => boolean;

/**
 * Until the window file installs its check, every sender counts as the desk,
 * so tests and other embedders keep working. The runtime probe for this
 * change verified the preload bridge is not exposed to subframes (the
 * overlay preview iframe sees no window.streamCleric), so naming the one
 * webContents is enough; a frame check is not needed.
 */
let senderCheck: SenderCheck = () => true;

/** The window file names the one window whose calls the desk answers. */
export function installDeskSender(check: SenderCheck): void {
  senderCheck = check;
}

/** True when the call came from the desk window itself. */
export function isDeskSender(event: IpcSender): boolean {
  return senderCheck(event);
}

/** The refusal a call from anywhere else gets. */
export const NOT_DESK_MESSAGE = "That request did not come from the app window.";

/** The window file's `on` helper: answer only the desk window, and redact a thrown error. */
export function handled(ipc: IpcMain): (channel: string, fn: (...args: unknown[]) => unknown) => void {
  return (channel, fn) => {
    ipc.handle(channel, (event, ...args) =>
      guard(() => {
        if (!isDeskSender(event)) throw new Error(NOT_DESK_MESSAGE);
        return fn(...args);
      }),
    );
  };
}
