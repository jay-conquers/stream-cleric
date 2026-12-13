import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hashSessionId, PortalSessions } from "../packages/bot/src/portal-sessions";
import { flushDurableWrites } from "../src/shared/durable-write";

describe("portal session file", () => {
  it("stores a hash and drops a broken file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sessions-"));
    const file = path.join(dir, "portal-sessions.json");
    const secret = "session-secret-test";
    const saved = new PortalSessions(file, 1_000);
    const cookie = saved.issue({ userId: "42", login: "examplechannel", role: "owner" }, 1_000, secret);
    await flushDurableWrites();
    const id = cookie.split(".")[0] ?? "";
    const text = fs.readFileSync(file, "utf8");
    expect(text).toContain(hashSessionId(id));
    expect(text).not.toContain(id);
    expect(text).toContain('"role": "owner"');

    const loaded = new PortalSessions(file, 1_000);
    expect(loaded.read(id, 1_000)).toMatchObject({ userId: "42", login: "examplechannel", role: "owner" });
    expect(loaded.read(id, 1_000 + 12 * 60 * 60 * 1000)).toBeNull();

    fs.writeFileSync(file, "{");
    expect(new PortalSessions(file, 1_000).read(id, 1_000)).toBeNull();
  });

  it("clears every login at once and saves the empty list", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sessions-"));
    const file = path.join(dir, "portal-sessions.json");
    const secret = "session-secret-test";
    const saved = new PortalSessions(file, 1_000);
    const owner = saved.issue({ userId: "42", login: "examplechannel", role: "owner" }, 1_000, secret);
    const mod = saved.issue({ userId: "8", login: "coolmod", role: "moderator" }, 1_000, secret);
    await flushDurableWrites();
    saved.clear();
    await flushDurableWrites();
    expect(saved.read(owner.split(".")[0] ?? "", 1_000)).toBeNull();
    expect(saved.read(mod.split(".")[0] ?? "", 1_000)).toBeNull();
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([]);
    // A restart reloads the empty list, not the cleared logins.
    expect(new PortalSessions(file, 1_000).read(owner.split(".")[0] ?? "", 1_000)).toBeNull();
  });
});
