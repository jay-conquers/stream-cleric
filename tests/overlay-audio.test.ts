import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OverlayAudio, overlayAudioFile, readOverlayAudio } from "../src/main/overlay-audio";
import { ConfigGuard } from "../src/shared/config-guard";
import { clampAlertVolume, mixAlertVolume } from "../src/shared/overlay-audio";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { buildCombinedOverlay } from "../src/main/redeems/combined-overlay";
import { buildChatOverlayPage } from "../src/main/chat/page";

describe("overlay alert volume", () => {
  it("leaves each item's level alone at 100% and scales it otherwise", () => {
    expect(clampAlertVolume(undefined)).toBe(1);
    expect(clampAlertVolume(2)).toBe(1);
    expect(clampAlertVolume(-1)).toBe(0);
    expect(mixAlertVolume(0.7, 1)).toBeCloseTo(0.7);
    expect(mixAlertVolume(1, 0.4)).toBeCloseTo(0.4);
    expect(mixAlertVolume(0.5, 0.5)).toBeCloseTo(0.25);
  });

  it("loads a missing file as full volume and refuses a newer file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-overlay-audio-"));
    const guard = new ConfigGuard();
    expect(readOverlayAudio(dir, guard).alerts).toBe(1);
    const events: unknown[] = [];
    const audio = new OverlayAudio(dir, (event) => events.push(event), guard);
    expect(await audio.save(0.4)).toBe(0.4);
    expect(events).toEqual([{ type: "overlay-audio", alerts: 0.4, shoutouts: 1 }]);
    expect(readOverlayAudio(dir, guard).alerts).toBe(0.4);
    fs.writeFileSync(overlayAudioFile(dir), JSON.stringify({ version: 9, alerts: 0.1 }));
    const newer = new ConfigGuard();
    expect(readOverlayAudio(dir, newer).alerts).toBe(1);
    expect(() => new OverlayAudio(dir, () => undefined, newer).save(0.2)).toThrow(/newer/);
    expect(JSON.parse(fs.readFileSync(overlayAudioFile(dir), "utf8")).version).toBe(9);
  });

  it("mixes alert audio on the page and keeps the plain speech card", () => {
    const alerts = buildAlertsPage("0.18.0").html;
    expect(alerts).toContain('message.type === "overlay-audio"');
    expect(alerts).toContain("setMixedVolume");
    expect(alerts).toContain("timerAudio.volume = Math.max(0, Math.min(1, Number(message.volume) || 0));");
    const both = buildCombinedOverlay({
      alertsHtml: alerts,
      chatHtml: buildChatOverlayPage("0.18.0").html,
      layer: "both",
      preset: "",
    });
    expect(both).toContain('id="tts-card" style="display:none;position:absolute;left:50%;top:8%;transform:translateX(-50%);max-width:70%;color:#fff;font:600 42px var(--tts-font, Noto Sans, Liberation Sans, DejaVu Sans, sans-serif);text-align:center;text-shadow:0 2px 6px #000"');
    expect(both).toContain('message.type === "tts-card"');
    expect(both).toContain("ttsAudio.currentTime / duration");
    expect(both).toContain('return "TEST"');
    expect(both).toContain("0.25s ease");
    expect(both).toContain('message.type === "tts-volume"');
    expect(both).toContain('message.type === "clip-show"');
  });
});
