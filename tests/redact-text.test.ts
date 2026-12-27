import { describe, expect, it } from "vitest";
import { SECRET_PATTERN, redact, redactProse, redactText } from "../src/shared/redact";

/** Obviously fake values. None of these looks like a real credential. */
const FAKE = {
  queryToken: "fake-query-token-0000",
  pathId: "123456789012345678",
  pathToken: "FAKEpathTOKENvalue0123456789",
  user: "fakeuser",
  password: "fakepass",
  oauth: "FAKE-OAUTH-VALUE-0000",
};

function noSecretPattern(text: string): void {
  SECRET_PATTERN.lastIndex = 0;
  expect(text).not.toMatch(SECRET_PATTERN);
}

describe("redactText", () => {
  it("drops a query token from a URL inside a sentence", () => {
    const out = redactText(`look at https://hooks.example/in?token=${FAKE.queryToken}&sig=fake now`);
    expect(out).not.toContain(FAKE.queryToken);
    expect(out).toContain("hooks.example/in");
  });

  it("shapes a path token from a webhook URL inside a sentence", () => {
    const out = redactText(`failed at https://discord.com/api/webhooks/${FAKE.pathId}/${FAKE.pathToken} today`);
    expect(out).not.toContain(FAKE.pathId);
    expect(out).not.toContain(FAKE.pathToken);
    expect(out).toContain("discord.com/api/webhooks/[redacted]/[redacted]");
  });

  it("drops credentials in userinfo", () => {
    const out = redactText(`relay https://${FAKE.user}:${FAKE.password}@relay.example.com:8443/a/b?token=fake`);
    expect(out).not.toContain(FAKE.user);
    expect(out).not.toContain(FAKE.password);
    expect(out).toContain("relay.example.com:8443/a/b");
  });

  it("leaves ordinary non-URL text untouched", () => {
    const kept = ["Live: cooking stream", "Usage: !lurk <minutes>", "note: buy milk", "12:30"];
    for (const text of kept) expect(redactText(text)).toBe(text);
  });

  it("keeps the host and path of an ordinary URL", () => {
    expect(redactText("see https://example.com/cooking/stream for the recipe")).toBe(
      "see example.com/cooking/stream for the recipe",
    );
  });

  it("leaves a sentence's punctuation outside the shaped URL", () => {
    expect(redactText("read https://example.com/cooking.")).toBe("read example.com/cooking.");
    expect(redactText("(https://example.com/cooking)")).toBe("(example.com/cooking)");
  });

  it("handles more than one URL in one string", () => {
    const out = redactText(`a https://one.example/a?token=${FAKE.queryToken} b https://two.example/${FAKE.pathToken}`);
    expect(out).not.toContain(FAKE.queryToken);
    expect(out).not.toContain(FAKE.pathToken);
    expect(out).toContain("one.example/a");
    expect(out).toContain("two.example/[redacted]");
  });

  it("still applies the shared credential rule to the rest of the text", () => {
    const out = redactText(`bot down oauth:${FAKE.oauth}`);
    expect(out).toBe("bot down oauth:[redacted]");
    noSecretPattern(out);
  });

  it("strips jwt-shaped keys and a fragment-carried secret (#853)", () => {
    const jwt = "fake-jwt-VALUE-000000";
    expect(redact(`seJwt=${jwt}`)).not.toContain(jwt);
    expect(redact(`jwtToken=${jwt}`)).not.toContain(jwt);
    expect(redact(`jwt=${jwt}`)).not.toContain(jwt);
    const out = redactProse(`see https://hooks.example/cb#token=${jwt} now`);
    expect(out).not.toContain(jwt);
    expect(out).toContain("hooks.example/cb");
    // Pins: query-carried and prefixed credentials are unchanged.
    expect(redactText(`https://hooks.example/in?token=${FAKE.queryToken}`)).not.toContain(FAKE.queryToken);
    expect(redact(`oauth:${FAKE.oauth}`)).toBe("oauth:[redacted]");
    expect(redact(`Authorization: Bearer ${FAKE.queryToken}`)).toBe("Authorization: Bearer [redacted]");
  });
});

describe("redactProse", () => {
  const key = "K".repeat(43);
  const ticket = `v1.eyJ2IjoxfQ.${"A".repeat(43)}`;

  it("removes a ticket and a key from prose carrying an overlay URL", () => {
    const out = redactProse(`failed https://h.example/overlay?key=${key}&ticket=${ticket} now`);
    expect(out).not.toContain(key);
    expect(out).not.toContain(ticket);
    expect(out).toContain("h.example/overlay");
  });

  it("removes a bare v1 ticket token in prose", () => {
    const out = redactProse(`refused ${ticket} here`);
    expect(out).not.toContain(ticket);
    expect(out).toContain("[redacted]");
  });

  it("removes a doc= ticket value", () => {
    const out = redactProse(`bad doc=${ticket}`);
    expect(out).not.toContain(ticket);
  });

  it("keeps a bare URL reduced to host and path", () => {
    expect(redactProse(`https://h.example/overlay?key=${key}&ticket=${ticket}`)).toBe("h.example/overlay");
  });
});
