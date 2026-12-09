import type { WindowIpc } from "./types";
import { guard, handled } from "./guard";

/** Assistant tokens, grants, and the audit list. The confirm window stays in the window file. */
export function registerMcpIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:mcp-state", () => runtime.mcpState());
  ipc.handle("app:mcp-enabled", (_event, enabled: unknown) => guard(() => runtime.mcpSetEnabled(enabled === true)));
  ipc.handle("app:mcp-generate", (_event, label: unknown) =>
    guard(() => {
      if (typeof label !== "string") throw new Error("Type a label for this assistant.");
      return runtime.mcpGenerate(label);
    }),
  );
  ipc.handle("app:mcp-revoke", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
      return runtime.mcpRevoke(id);
    }),
  );
  ipc.handle("app:mcp-grants", (_event, id: unknown, patch: unknown) =>
    guard(() => {
      if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
      return runtime.mcpSetGrants(id, patch);
    }),
  );
  ipc.handle("app:mcp-opt-out", (_event, id: unknown, patch: unknown) =>
    guard(() => {
      if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
      return runtime.mcpSetOptOut(id, patch);
    }),
  );
  ipc.handle("app:mcp-audit", () => runtime.mcpAudit());
  ipc.handle("app:mcp-audit-clear", () => guard(() => runtime.mcpAuditClear()));
}
