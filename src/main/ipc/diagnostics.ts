import fs from "node:fs";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Support diagnostics: the bundle is assembled in main and the save writes it in main. */
export function registerDiagnosticsIpc(deps: WindowIpc): void {
  const { ipc, runtime, dialog } = deps;
  const on = handled(ipc);
  on("app:diagnostics-export", async () => {
    // The same flow as the assistant audit export: the person picks the file,
    // and the write is a normal local write. No bundle content reaches the window.
    const packed = runtime.diagnosticsExport();
    const result = await dialog.showSaveDialog({
      title: "Export diagnostics",
      defaultPath: packed.name,
      filters: [{ name: "Diagnostics", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.promises.writeFile(result.filePath, packed.text, "utf8");
    return { saved: true };
  });
}
