import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Assistant tokens, grants, and the audit list. The confirm window stays in the window file. */
export function registerMcpIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:mcp-state", () => runtime.mcpState());
  on("app:mcp-enabled", (enabled) => runtime.mcpSetEnabled(enabled === true));
  on("app:mcp-generate", (label) => {
    if (typeof label !== "string") throw new Error("Type a label for this assistant.");
    return runtime.mcpGenerate(label);
  });
  on("app:mcp-revoke", (id) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
    return runtime.mcpRevoke(id);
  });
  on("app:mcp-grants", (id, patch) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
    return runtime.mcpSetGrants(id, patch);
  });
  on("app:mcp-opt-out", (id, patch) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
    return runtime.mcpSetOptOut(id, patch);
  });
  on("app:mcp-audit", () => runtime.mcpAudit());
  on("app:mcp-audit-clear", () => runtime.mcpAuditClear());
}
