import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { packagePermissionLines, livePackageMessage, packagePermissionAllowed } from "../src/shared/live-package";
import type { LiveValueKey } from "../src/shared/live-snapshot";
import { TWITCH_SUBS_ALLOW, YOUTUBE_MEMBERS_ALLOW } from "../src/shared/optional-counts";
import { WIDGET_CSP } from "../src/shared/widget-sandbox";
import { OverlayPackageConfirm } from "../src/renderer/components/OverlayPackageConfirm";

describe("live package permissions", () => {
  it("allows inventory keys and refuses anything else", () => {
    expect(packagePermissionAllowed("events")).toBe(true);
    expect(packagePermissionAllowed("chat")).toBe(true);
    expect(packagePermissionAllowed("store")).toBe(true);
    expect(packagePermissionAllowed("audio")).toBe(true);
    expect(packagePermissionAllowed("live:twitch.game")).toBe(true);
    expect(packagePermissionAllowed("live:youtube.game")).toBe(true);
    expect(packagePermissionAllowed("live:kick.followers")).toBe(true);
    expect(packagePermissionAllowed("live:twitch.subs")).toBe(true);
    expect(packagePermissionAllowed("live:youtube.members")).toBe(true);
    expect(packagePermissionAllowed("network")).toBe(false);
    expect(packagePermissionAllowed("twitch.game")).toBe(false);
    expect(packagePermissionAllowed("live:")).toBe(false);
    expect(packagePermissionAllowed("live:twitch.nope")).toBe(false);
    expect(packagePermissionAllowed("LIVE:twitch.game")).toBe(false);
  });

  it("shows sentences and keeps the events line", () => {
    expect(packagePermissionLines(["events", "chat", "store", "audio"])).toEqual(["events, chat, store, audio"]);
    expect(packagePermissionLines([])).toEqual(["none"]);
    expect(packagePermissionLines(["events", "live:twitch.game", "live:twitch.live"])).toEqual([
      "events",
      "Reads the Twitch category and whether Twitch is live.",
    ]);
    expect(packagePermissionLines(["live:twitch.game", "live:twitch.title", "live:twitch.live"])).toEqual([
      "Reads the Twitch category, the Twitch title, and whether Twitch is live.",
    ]);
    expect(packagePermissionLines(["live:twitch.subs"])).toEqual(["Reads the subscriber count"]);
    expect(packagePermissionLines(["live:youtube.members"])).toEqual([
      "Reads the member count. The count stays unknown until you allow it in Settings.",
    ]);
    expect(packagePermissionLines(["live:twitch.game", "live:twitch.subs", "live:youtube.members"])).toEqual([
      "Reads the Twitch category.",
      "Reads the subscriber count",
      "Reads the member count. The count stays unknown until you allow it in Settings.",
    ]);
    const lines = packagePermissionLines(["events", "live:twitch.game", "live:twitch.subs", "live:youtube.members"]);
    expect(lines.join("\n")).not.toContain("live:");
    expect(lines.join("\n")).not.toContain(TWITCH_SUBS_ALLOW);
    expect(lines.join("\n")).not.toContain(YOUTUBE_MEMBERS_ALLOW);
  });

  it("renders the confirm screen without the raw token or an Allow button", () => {
    const html = renderToStaticMarkup(createElement(OverlayPackageConfirm, {
      view: {
        token: "token",
        kind: "widget",
        name: "Goal bar",
        id: "example.goal-bar",
        version: "1.2.0",
        author: "Ada",
        license: "MIT",
        licenseLabel: "MIT",
        attribution: "Ada",
        homepage: "",
        permissions: ["events", "live:twitch.game", "live:twitch.live", "live:twitch.subs", "live:youtube.members"],
        files: ["manifest.json"],
        sha256: "ab",
        note: "This package runs in a sandbox on the overlay. It cannot reach the network, other widgets, or files on this computer.",
        needsLicenseAck: false,
      },
      onAccept: async () => undefined,
      onCancel: () => undefined,
    }));
    expect(html).toContain("events");
    expect(html).toContain("Reads the Twitch category and whether Twitch is live.");
    expect(html).toContain("Reads the subscriber count");
    expect(html).toContain("Reads the member count. The count stays unknown until you allow it in Settings.");
    expect(html).not.toContain("live:");
    expect(html).not.toContain(">Allow<");
    expect(html).not.toContain(TWITCH_SUBS_ALLOW);
    expect(html).not.toContain(YOUTUBE_MEMBERS_ALLOW);
    expect(html).toContain("package-accept");
    expect(WIDGET_CSP).toContain("connect-src 'none'");
  });
});

describe("live message", () => {
  it("drops unlisted and absent keys and scrubs every string", () => {
    const values = {
      "twitch.game": "Science & Technology https://evil.test /home/secret/token.txt user@example.com",
      "twitch.live": "true",
      "twitch.viewers": "12",
      "twitch.latestFollower": "A".repeat(50),
      "twitch.subs": "4",
      "twitch.latestCheerAmount": "100 bits",
      "soundtimers.track": "",
      "obs.scene": "Program",
      actor: { id: "user-1" },
      token: "secret-token",
      id: "user-1",
    } as Partial<Record<LiveValueKey, string>>;
    const message = livePackageMessage(
      ["events", "live:twitch.game", "live:twitch.live", "live:twitch.latestFollower", "live:twitch.latestCheerAmount", "live:soundtimers.track"],
      values,
    );
    expect(message).toEqual({
      v: 1,
      type: "live",
      data: {
        "twitch.game": "Science & Technology",
        "twitch.live": "true",
        "twitch.latestFollower": "A".repeat(40),
        "twitch.latestCheerAmount": "100 bits",
        "soundtimers.track": "",
      },
    });
    const text = JSON.stringify(message);
    expect(text).not.toContain("http");
    expect(text).not.toContain("/home/");
    expect(text).not.toContain("@");
    expect(text).not.toContain("user-1");
    expect(text).not.toContain("secret-token");
    expect(text).not.toContain("twitch.viewers");
    expect(text).not.toContain("twitch.subs");
    expect(text).not.toContain("actor");
    expect(text).not.toContain("\"id\"");
    expect(text).not.toContain("null");
  });

  it("omits a count until a read has put the decimal string on the snapshot", () => {
    expect(livePackageMessage(["live:twitch.subs", "live:twitch.game"], { "twitch.game": "Science & Technology" })).toEqual({
      v: 1,
      type: "live",
      data: { "twitch.game": "Science & Technology" },
    });
    expect(livePackageMessage(["live:twitch.subs"], {})).toEqual({ v: 1, type: "live", data: {} });
    expect(livePackageMessage(["live:twitch.subs"], { "twitch.subs": "4" })?.data).toEqual({ "twitch.subs": "4" });
    expect(livePackageMessage(["live:twitch.subs"], { "twitch.subs": "0" })?.data).toEqual({ "twitch.subs": "0" });
    expect(livePackageMessage(["live:youtube.members"], { "youtube.members": "6" })?.data).toEqual({ "youtube.members": "6" });
    expect(livePackageMessage(["live:youtube.members"], {})?.data).toEqual({});
    expect(livePackageMessage(["live:youtube.game", "live:kick.followers"], {})?.data).toEqual({});
    expect(livePackageMessage(["events", "chat"], { "twitch.game": "Science & Technology" })).toBeNull();
    expect(livePackageMessage(["live:twitch.latestFollower"], { "twitch.latestFollower": "https://evil.test/a" })?.data).toEqual({});
    expect(livePackageMessage(["live:twitch.latestFollower"], { "twitch.latestFollower": "C:\\Users\\secret\\token.txt" })?.data).toEqual({});
    expect(livePackageMessage(["live:twitch.latestFollower"], { "twitch.latestFollower": "localhost" })?.data).toEqual({});
    expect(livePackageMessage(["live:twitch.title"], { "twitch.title": "T".repeat(90) })?.data["twitch.title"]).toHaveLength(80);
    expect(livePackageMessage(["live:obs.scene"], { "obs.scene": "Starting Soon" })?.data).toEqual({ "obs.scene": "Starting Soon" });
  });
});
