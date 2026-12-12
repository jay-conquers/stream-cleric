import type { WindowIpc } from "./types";
import { guard } from "./guard";

export function registerPollIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  ipc.handle("app:polls-state", () => runtime.pollsScreen());
  ipc.handle("app:polls-start", (_event, draft: unknown) => guard(() => runtime.pollsStart(draft)));
  ipc.handle("app:polls-end", () => guard(() => runtime.pollsEnd()));
  ipc.handle("app:polls-cancel", () => guard(() => runtime.pollsCancel()));
  ipc.handle("app:polls-announce", (_event, on: unknown) => guard(() => runtime.pollsAnnounce(on === true)));
  ipc.handle("app:polls-show-graph", (_event, on: unknown) => guard(() => runtime.pollsShowGraph(on === true)));
  ipc.handle("app:polls-graph-style", (_event, style: unknown) => guard(() => runtime.pollsGraphStyle(style)));
  ipc.handle("app:polls-rerun", (_event, id: unknown) => guard(() => runtime.pollsRerun(typeof id === "string" ? id : "")));
}
