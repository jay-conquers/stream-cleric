import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** The actions list, the panic switch, and a test run. */
export function registerActionIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:actions-state", () => runtime.actionsState());
  on("app:actions-enabled", (enabled) => runtime.actionsSetEnabled(enabled === true));
  on("app:actions-save", (rules) => runtime.actionsSave(rules));
  on("app:actions-panic", () => runtime.actionsPanic());
  on("app:actions-test", (rule) => runtime.actionsTest(rule));
  on("app:actions-skip", () => runtime.actionsSkip());
  on("app:actions-clear", () => runtime.actionsClear());
}
