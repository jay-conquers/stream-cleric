import type { WindowIpc } from "./types";
import { handled } from "./guard";

export function registerPollIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:polls-state", () => runtime.pollsScreen());
  on("app:polls-start", (draft) => runtime.pollsStart(draft));
  on("app:polls-end", () => runtime.pollsEnd());
  on("app:polls-cancel", () => runtime.pollsCancel());
  on("app:polls-announce", (value) => runtime.pollsAnnounce(value === true));
  on("app:polls-show-graph", (value) => runtime.pollsShowGraph(value === true));
  on("app:polls-graph-style", (style) => runtime.pollsGraphStyle(style));
  on("app:polls-rerun", (id) => runtime.pollsRerun(typeof id === "string" ? id : ""));
}
