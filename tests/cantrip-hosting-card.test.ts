import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HostingCard } from "../src/renderer/components/settings/HostingSection";
import type { CantripStatus } from "../src/shared/cantrip";

function render(status: CantripStatus): string {
  return renderToStaticMarkup(
    createElement(HostingCard, {
      status,
      busy: false,
      error: null,
      onConnect: () => undefined,
      onCancel: () => undefined,
      onDisconnect: () => undefined,
      onDismissNotice: () => undefined,
    }),
  );
}

describe("Stream Cleric hosting card", () => {
  it("shows the plain offer and Connect when unlinked", () => {
    const html = render({ state: "unlinked", notice: null });
    expect(html).toContain("Stream Cleric hosting");
    expect(html).toContain("Hosted highlights processing on Cantrip");
    expect(html).toContain("platform logins never leave this PC");
    expect(html).toContain(">Connect<");
    expect(html).not.toContain("Disconnect");
  });

  it("shows the large copyable code, the instruction, waiting, and Cancel", () => {
    const html = render({
      state: "awaiting-approval",
      userCode: "ABCD-1234",
      expiresAt: 1_900_000_000_000,
      verificationUrl: "https://api.cantriplabs.com/activate",
      notice: null,
    });
    expect(html).toContain('data-testid="hosting-user-code">ABCD-1234</code>');
    expect(html).toContain("Enter this code on the Cantrip page that just opened in your browser.");
    expect(html).toContain("Waiting for approval");
    expect(html).toContain(">Cancel<");
    expect(html).toContain(">Copy<");
  });

  it("shows the install, plain-word scopes, plan, counts, and Disconnect when linked", () => {
    const html = render({
      state: "linked",
      installName: "Studio PC",
      scopes: ["jobs:submit", "pool:sync", "subscription:read", "jobs:results"],
      linkedAt: "2026-12-30T12:00:00.000Z",
      subscription: { tier: "basic", status: "active", counts: { jobsRemaining: 3 } },
      reachable: true,
      hostedJobsEntitled: false,
      notice: null,
    });
    expect(html).toContain("Studio PC");
    expect(html).toContain("Linked on December 30, 2026");
    expect(html).toContain("Run highlight jobs");
    expect(html).toContain("Sync your pool");
    expect(html).toContain("Read your plan");
    expect(html).toContain("Read job results");
    expect(html).toContain("Plan: basic · active");
    expect(html).toContain("Jobs remaining: 3 remaining");
    expect(html).toContain(">Disconnect<");
  });

  it("hides counts when the summary does not carry them", () => {
    const html = render({
      state: "linked",
      installName: "Studio PC",
      scopes: ["jobs:submit"],
      linkedAt: "2026-12-30T12:00:00.000Z",
      subscription: { tier: "basic", status: "active", counts: null },
      reachable: true,
      hostedJobsEntitled: false,
      notice: null,
    });
    expect(html).toContain("Plan: basic · active");
    expect(html).not.toContain("remaining");
    expect(html).not.toContain('data-testid="hosting-counts"');
  });

  it("shows the unreachable note and the one-shot notice", () => {
    const html = render({
      state: "linked",
      installName: "Studio PC",
      scopes: ["jobs:submit"],
      linkedAt: "2026-12-30T12:00:00.000Z",
      subscription: null,
      reachable: false,
      hostedJobsEntitled: false,
      notice: "This install was disconnected from the Cantrip account.",
    });
    expect(html).toContain("reach Cantrip right now.");
    expect(html).toContain("This install was disconnected from the Cantrip account.");
    expect(html).toContain(">Dismiss<");
  });
});
