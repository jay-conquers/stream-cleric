import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { registerAskIpc } from "../src/main/ipc/ask";
import { registerOverlayIpc } from "../src/main/ipc/overlay";
import type { WindowIpc } from "../src/main/ipc/types";
import { LAYOUT_ZIP_BYTES, WIDGET_ZIP_BYTES } from "../src/shared/widget-package";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ipc-reads-"));
}

function sparse(file: string, size: number): void {
  const handle = fs.openSync(file, "w");
  fs.ftruncateSync(handle, size);
  fs.closeSync(handle);
}

function harness(picked: string | null) {
  const handlers = new Map<string, Handler>();
  const inspected: { bytes: Buffer; kind: string }[] = [];
  const deps = {
    ipc: {
      handle: (channel: string, fn: Handler) => handlers.set(channel, fn),
      on: () => undefined,
    },
    dialog: {
      showOpenDialog: async () => ({ canceled: picked === null, filePaths: picked === null ? [] : [picked] }),
    },
    shell: {},
    runtime: {
      inspectOverlayPackageBytes: (bytes: Buffer, kind: string) => {
        inspected.push({ bytes, kind });
        return { ok: true as const };
      },
    },
    requireUpdates: () => {
      throw new Error("no updates in this harness");
    },
  } as unknown as WindowIpc;
  return { handlers, inspected, deps };
}

describe("package picker reads", () => {
  it("refuses an oversized widget package from its size, before reading it", async () => {
    const dir = tempDir();
    const file = path.join(dir, "big.sc-widget");
    sparse(file, WIDGET_ZIP_BYTES + 1);
    const { handlers, inspected, deps } = harness(file);
    registerOverlayIpc(deps);
    const handler = handlers.get("app:overlay-package-file");
    if (!handler) throw new Error("handler missing");
    await expect(handler({})).rejects.toThrow(`That package is ${WIDGET_ZIP_BYTES + 1} bytes. The limit is ${WIDGET_ZIP_BYTES} bytes.`);
    expect(inspected).toEqual([]);
  });

  it("refuses an oversized layout package against the layout limit", async () => {
    const dir = tempDir();
    const file = path.join(dir, "big.sc-layout");
    sparse(file, LAYOUT_ZIP_BYTES + 1);
    const { handlers, inspected, deps } = harness(file);
    registerOverlayIpc(deps);
    const handler = handlers.get("app:overlay-package-file");
    if (!handler) throw new Error("handler missing");
    await expect(handler({})).rejects.toThrow(`That package is ${LAYOUT_ZIP_BYTES + 1} bytes. The limit is ${LAYOUT_ZIP_BYTES} bytes.`);
    expect(inspected).toEqual([]);
  });

  it("still hands a package under the limit to the inspector", async () => {
    const dir = tempDir();
    const file = path.join(dir, "small.sc-widget");
    fs.writeFileSync(file, Buffer.from("pk-bytes"));
    const { handlers, inspected, deps } = harness(file);
    registerOverlayIpc(deps);
    const handler = handlers.get("app:overlay-package-file");
    if (!handler) throw new Error("handler missing");
    await expect(handler({})).resolves.toEqual({ ok: true });
    expect(inspected).toHaveLength(1);
    expect(inspected[0]?.kind).toBe("widget");
    expect(inspected[0]?.bytes.toString("utf8")).toBe("pk-bytes");
  });
});

describe("ask file picker reads", () => {
  it("returns only the head of a long file", async () => {
    const dir = tempDir();
    const file = path.join(dir, "notes.txt");
    fs.writeFileSync(file, `head-${"a".repeat(300_000)}-tail`);
    const { handlers, deps } = harness(file);
    registerAskIpc(deps);
    const handler = handlers.get("app:ask-pick");
    if (!handler) throw new Error("handler missing");
    const text = (await handler({})) as string;
    expect(text.length).toBe(200_000);
    expect(text.startsWith("head-aaaa")).toBe(true);
    expect(text.includes("tail")).toBe(false);
  });

  it("returns a short file whole", async () => {
    const dir = tempDir();
    const file = path.join(dir, "small.txt");
    fs.writeFileSync(file, "everything fits");
    const { handlers, deps } = harness(file);
    registerAskIpc(deps);
    const handler = handlers.get("app:ask-pick");
    if (!handler) throw new Error("handler missing");
    await expect(handler({})).resolves.toBe("everything fits");
  });
});
