import { describe, expect, it } from "vitest";
import {
  canManageUnbanRequests,
  mergeUnbanRequests,
  sortUnbanRequests,
  helixPageCursor,
  unbanRequestFromRecord,
  upsertUnbanRequest,
  validResolutionText,
  withoutUnbanRequest,
  type UnbanRequest,
} from "../src/shared/unban-requests";

function request(id: string, createdAt: number, text = ""): UnbanRequest {
  return { id, userId: `u-${id}`, userLogin: `login-${id}`, userName: `Name ${id}`, text, createdAt };
}

describe("unban request queue model", () => {
  it("keeps the queue oldest first and replaces a row with the same id", () => {
    const start = [request("b", 200), request("a", 100)];
    expect(sortUnbanRequests(start).map((entry) => entry.id)).toEqual(["a", "b"]);
    const added = upsertUnbanRequest(start, request("c", 150));
    expect(added.map((entry) => entry.id)).toEqual(["a", "c", "b"]);
    const replaced = upsertUnbanRequest(added, request("c", 150, "updated words"));
    expect(replaced).toHaveLength(3);
    expect(replaced.find((entry) => entry.id === "c")?.text).toBe("updated words");
    expect(withoutUnbanRequest(replaced, "c").map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(withoutUnbanRequest(replaced, "missing")).toHaveLength(3);
  });

  it("merges a seed instead of replacing: live creates survive, resolved rows stay gone, stale rows drop", () => {
    const fetchStartedAt = 1_000;
    const atStart = new Set(["old", "resolved", "gone"]);
    // "live" was created during the fetch (not in the start set); "resolved" was
    // removed from the live queue during the fetch but is in the stale snapshot.
    const current = [request("old", 100), request("gone", 200), request("live", 900)];
    const fetched = [request("old", 100, "fresher"), request("resolved", 300)];
    const merged = mergeUnbanRequests(current, fetched, atStart, fetchStartedAt);
    expect(merged.map((entry) => entry.id)).toEqual(["old", "live"]);
    expect(merged.find((entry) => entry.id === "old")?.text).toBe("fresher");
    // A row created at/after the fetch start is preserved even if it was in the start set.
    const mergedLate = mergeUnbanRequests([request("old", 100), request("late", 1_500)], [request("old", 100)], new Set(["old", "late"]), fetchStartedAt);
    expect(mergedLate.map((entry) => entry.id)).toEqual(["old", "late"]);
  });

  it("reads the manage scope and the resolution note rules", () => {
    expect(canManageUnbanRequests(["moderator:read:unban_requests"])).toBe(false);
    expect(canManageUnbanRequests(["moderator:manage:unban_requests"])).toBe(true);
    expect(canManageUnbanRequests(undefined)).toBe(false);
    expect(validResolutionText(undefined)).toBe(true);
    expect(validResolutionText("short note")).toBe(true);
    expect(validResolutionText("x".repeat(500))).toBe(true);
    expect(validResolutionText("x".repeat(501))).toBe(false);
  });

  it("parses Helix rows and page cursors, and refuses rows without ids", () => {
    const parsed = unbanRequestFromRecord(
      { id: "req-1", user_id: "99", user_login: "troll", user_name: "Troll", text: "sorry", created_at: "2026-11-23T18:00:00.000Z" },
      123,
    );
    expect(parsed).toEqual({
      id: "req-1",
      userId: "99",
      userLogin: "troll",
      userName: "Troll",
      text: "sorry",
      createdAt: Date.parse("2026-11-23T18:00:00.000Z"),
    });
    expect(unbanRequestFromRecord({ user_id: "99" }, 123)).toBeNull();
    expect(unbanRequestFromRecord({ id: "req-1" }, 123)).toBeNull();
    expect(unbanRequestFromRecord(null, 123)).toBeNull();
    expect(unbanRequestFromRecord({ id: "req-2", user_id: "98", created_at: "not a date" }, 456)?.createdAt).toBe(456);
    expect(helixPageCursor({ pagination: { cursor: "abc" } })).toBe("abc");
    expect(helixPageCursor({ pagination: {} })).toBe("");
    expect(helixPageCursor({})).toBe("");
  });
});
