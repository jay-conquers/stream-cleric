import type { IpcMain } from "electron";
import { redactError } from "../../shared/redact";

/** Turns a thrown error into the sentence the window already shows. */
export async function guard<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new Error(redactError(err));
  }
}

/** The window file's `on` helper: ignore the event, and redact a thrown error. */
export function handled(ipc: IpcMain): (channel: string, fn: (...args: unknown[]) => unknown) => void {
  return (channel, fn) => {
    ipc.handle(channel, (_event, ...args) => guard(() => fn(...args)));
  };
}
