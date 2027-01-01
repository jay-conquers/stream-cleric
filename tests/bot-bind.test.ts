import { describe, expect, it } from "vitest";

import { formatUrlAuthority, resolveBotBind } from "../packages/bot/src/bind.ts";

describe("resolveBotBind", () => {
  it("keeps the loopback default when unset or empty", () => {
    expect(resolveBotBind(undefined)).toBe("127.0.0.1");
    expect(resolveBotBind("")).toBe("127.0.0.1");
    expect(resolveBotBind("   ")).toBe("127.0.0.1");
  });

  it("honors explicit IP literals, including the hosted dual-stack bind", () => {
    expect(resolveBotBind("0.0.0.0")).toBe("0.0.0.0");
    expect(resolveBotBind("::")).toBe("::");
    expect(resolveBotBind("192.168.1.20")).toBe("192.168.1.20");
    expect(resolveBotBind(" :: ")).toBe("::");
  });

  it("falls back to loopback for non-literal values", () => {
    expect(resolveBotBind("localhost")).toBe("127.0.0.1");
    expect(resolveBotBind("all-interfaces")).toBe("127.0.0.1");
  });
});

describe("formatUrlAuthority", () => {
  it("brackets IPv6 literals and passes other hosts through", () => {
    expect(formatUrlAuthority("::")).toBe("[::]");
    expect(formatUrlAuthority("::1")).toBe("[::1]");
    expect(formatUrlAuthority("[::1]")).toBe("[::1]");
    expect(formatUrlAuthority("127.0.0.1")).toBe("127.0.0.1");
    expect(formatUrlAuthority("0.0.0.0")).toBe("0.0.0.0");
    expect(formatUrlAuthority("localhost")).toBe("localhost");
  });

  it("makes a parseable request URL from the dual-stack bind", () => {
    expect(new URL("/healthz", `http://${formatUrlAuthority(resolveBotBind("::"))}`).href).toBe(
      "http://[::]/healthz",
    );
  });
});
