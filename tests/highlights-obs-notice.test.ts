import { describe, expect, it } from "vitest";
import { highlightsObsNotice } from "../src/shared/highlights";

const FIRST = "Not connected to OBS, so recordings will not be prepared automatically and no stream signals are being captured.";

describe("Highlights OBS notice", () => {
  it("asks for the OBS WebSocket password when none is saved", () => {
    const notice = highlightsObsNotice({ connected: false, hasPassword: false });
    expect(notice).toBe(`${FIRST} Add the OBS WebSocket password under Settings → Accounts & connections → OBS.`);
    expect(notice).toContain("Settings → Accounts & connections → OBS");
  });

  it("points at OBS and the saved settings when a password is saved but OBS is unreachable", () => {
    const notice = highlightsObsNotice({ connected: false, hasPassword: true });
    expect(notice).toBe(`${FIRST} Check that OBS is running and that the saved settings match it.`);
    expect(notice).toContain("OBS is running");
  });

  it("says nothing while OBS is connected or before the state is read", () => {
    expect(highlightsObsNotice({ connected: true, hasPassword: false })).toBeNull();
    expect(highlightsObsNotice({ connected: true, hasPassword: true })).toBeNull();
    expect(highlightsObsNotice(null)).toBeNull();
    expect(highlightsObsNotice(undefined)).toBeNull();
  });
});
