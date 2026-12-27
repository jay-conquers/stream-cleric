import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ActionClips } from "../src/main/actions/overlay-sound";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { OverlayServer } from "../src/main/server";
import { ConfigGuard } from "../src/shared/config-guard";
import { buildChimeWav } from "../src/shared/chat-alert";
import { testAuth } from "./helpers/overlay-auth";

describe("one desk does not share another desk's memory", () => {
  it("keeps file notices on the guard that read the file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-guard-"));
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, "{");
    const first = new ConfigGuard();
    const second = new ConfigGuard();
    expect(first.readUserJson(file, { using: "defaults" }).kind).toBe("corrupt");
    expect(first.configNoticeList().length).toBe(1);
    expect(second.configNoticeList()).toEqual([]);
  });

  it("serves a clip only from the desk that held it", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const left = new DeskHost();
    const right = new DeskHost();
    left.clips.register(server);
    const port = await server.start(0);
    const id = left.clips.hold(buildChimeWav(), "audio/wav");
    expect((await fetch(`http://127.0.0.1:${port}/overlay/action-sound/${id}`)).status).toBe(200);
    const other = new ActionClips();
    other.register(server);
    expect(right.clips.hold(buildChimeWav(), "audio/wav")).not.toBe(id);
    await server.stop();
  });
});
