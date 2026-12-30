import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hashSessionId, PortalSessions, PORTAL_SESSION_MS } from "../packages/bot/src/portal-sessions";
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

  it("lists the live sessions sorted by login then user, never the id hash", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sessions-"));
    const file = path.join(dir, "portal-sessions.json");
    const secret = "session-secret-test";
    const start = 1_000;
    const saved = new PortalSessions(file, start);
    // The stale login is issued first and its window closes before the list.
    saved.issue({ userId: "7", login: "ace", role: "moderator" }, start, secret);
    saved.issue({ userId: "9", login: "coolmod", role: "moderator" }, start + 60_000, secret);
    saved.issue({ userId: "8", login: "coolmod", role: "moderator" }, start + 60_000, secret);
    saved.issue({ userId: "42", login: "examplechannel", role: "owner" }, start + 60_000, secret);
    await flushDurableWrites();

    const live = saved.list(start + PORTAL_SESSION_MS + 1);
    // Same login sorts by userId; login sorts before userId.
    expect(live).toEqual([
      { userId: "8", login: "coolmod", role: "moderator", expiresAt: start + 60_000 + PORTAL_SESSION_MS },
      { userId: "9", login: "coolmod", role: "moderator", expiresAt: start + 60_000 + PORTAL_SESSION_MS },
      { userId: "42", login: "examplechannel", role: "owner", expiresAt: start + 60_000 + PORTAL_SESSION_MS },
    ]);
    for (const row of live) expect(Object.keys(row).sort()).toEqual(["expiresAt", "login", "role", "userId"]);

    // The sweep persisted with the list: a fresh store sees the same rows.
    expect(new PortalSessions(file, start + PORTAL_SESSION_MS + 1).list(start + PORTAL_SESSION_MS + 1)).toEqual(live);
  });

  it("deletes every session of one user, leaves the others, and reports the count", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sessions-"));
    const file = path.join(dir, "portal-sessions.json");
    const secret = "session-secret-test";
    const start = 1_000;
    const saved = new PortalSessions(file, start);
    const modOne = saved.issue({ userId: "8", login: "coolmod", role: "moderator" }, start, secret).split(".")[0] ?? "";
    const modTwo = saved.issue({ userId: "8", login: "coolmod", role: "moderator" }, start, secret).split(".")[0] ?? "";
    const owner = saved.issue({ userId: "42", login: "examplechannel", role: "owner" }, start, secret).split(".")[0] ?? "";
    const other = saved.issue({ userId: "9", login: "friend", role: "moderator" }, start, secret).split(".")[0] ?? "";
    await flushDurableWrites();

    expect(saved.deleteByUser("8")).toBe(2);
    expect(saved.list(start)).toEqual([
      { userId: "42", login: "examplechannel", role: "owner", expiresAt: start + PORTAL_SESSION_MS },
      { userId: "9", login: "friend", role: "moderator", expiresAt: start + PORTAL_SESSION_MS },
    ]);
    expect(saved.read(modOne, start)).toBeNull();
    expect(saved.read(modTwo, start)).toBeNull();
    expect(saved.read(owner, start)).not.toBeNull();
    expect(saved.read(other, start)).not.toBeNull();
    // Nothing left to remove is a normal outcome, not an error.
    expect(saved.deleteByUser("8")).toBe(0);
    expect(saved.deleteByUser("nobody")).toBe(0);

    // A store re-opened on the same file sees the post-revoke list.
    await flushDurableWrites();
    expect(new PortalSessions(file, start).list(start)).toEqual(saved.list(start));
  });
});
