// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { installShoutoutPlayer } from "../src/overlay/shoutout";

describe("shoutout name card", () => {
  it("stays under a silent clean video", async () => {
    const page = buildAlertsPage("test").html;
    document.documentElement.innerHTML = page.replace(/<script[\s\S]*?<\/script>/gi, "");
    const rule = page.match(/#shoutout-stage video, #shoutout-stage iframe \{[^}]+\}/)?.[0] ?? "";
    expect(rule).toContain("position: relative");
    expect(page).toContain("video, img { position: absolute;");

    HTMLMediaElement.prototype.play = () => Promise.resolve();
    const player = installShoutoutPlayer({
      clipPrefix: "/overlay/shoutout-clip/",
      donePath: "/overlay/shoutout-done",
      onIdle: () => undefined,
    });
    player.setVolume(0);
    player.handle({
      type: "shoutout-play",
      id: "a".repeat(32),
      mode: "video",
      displayName: "Gaules",
      login: "gaules",
      title: "A clean clip",
      volume: 0,
      durationMs: 8000,
    });
    await Promise.resolve();

    const video = document.querySelector("#shoutout-stage video");
    const card = document.querySelector(".shoutout-card");
    if (!(video instanceof HTMLVideoElement) || !(card instanceof HTMLElement)) throw new Error("missing shoutout stage");
    expect(video.volume).toBe(0);
    expect(getComputedStyle(video).position).toBe("relative");
    expect(card.textContent).toContain("Gaules");
    expect(card.textContent).toContain("@gaules");
    expect(card.textContent).toContain("A clean clip");
    expect(video.style.display).not.toBe("none");
    expect(document.querySelector("#shoutout-stage")?.contains(card)).toBe(true);
  });
});
