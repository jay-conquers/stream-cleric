import fs from "node:fs";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Assistant tokens, grants, the audit list, and the audit export. The confirm window stays in the window file. */
export function registerMcpIpc(deps: WindowIpc): void {
  const { ipc, runtime, dialog } = deps;
  const on = handled(ipc);
  on("app:mcp-state", () => runtime.mcpState());
  on("app:mcp-client-info", () => runtime.mcpClientInfo());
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
  on("app:mcp-expiry", (id, expiresAt) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
    // null takes the expiry off. Anything else has to be a time after the epoch.
    if (expiresAt !== null && !(typeof expiresAt === "number" && Number.isFinite(expiresAt) && expiresAt > 0)) {
      throw new Error("Choose Never, 7 days, 30 days, or 90 days for this token's expiry.");
    }
    return runtime.mcpSetExpiry(id, expiresAt);
  });
  on("app:mcp-allow", (id, patch) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
    return runtime.mcpSetAllow(id, patch);
  });
  on("app:mcp-audit", () => runtime.mcpAudit());
  on("app:mcp-audit-clear", () => runtime.mcpAuditClear());
  on("app:mcp-audit-export", async () => {
    // The same save flow as the overlay exports: the person picks the file, and the save is a normal write.
    const packed = runtime.mcpAuditExport();
    const result = await dialog.showSaveDialog({
      title: "Export assistant actions",
      defaultPath: packed.name,
      filters: [{ name: "Audit log", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.promises.writeFile(result.filePath, packed.text, "utf8");
    return { saved: true };
  });
}
