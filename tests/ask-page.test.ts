// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AskImportPanel } from "../src/renderer/components/AskImportPanel";
import { AskView } from "../src/renderer/components/AskView";
import { newAskProfile, SAMPLE_PERSONA, type AskProfile } from "../src/shared/ask-ai";
import type { AskImportView, AskScreen } from "../src/shared/ask-desk";
import type { StreamClericApi } from "../src/shared/api";

const SECRET = "xai-secret-value-should-not-leak";

function viewOf(profile: AskProfile, keySaved = false, hookSaved = false): AskScreen {
  return {
    profiles: [{
      profile,
      keySaved,
      hookSaved,
      voiceNote: "",
      spend: { spent: 0, remaining: null, warn: false },
      status: "",
      recall: { exchanges: 0, facts: [] },
    }],
    voices: [],
    message: "",
  };
}

describe("Ask page", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  async function render(): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(AskView));
    });
    return host;
  }

  it("saves a persona, clears the key, and sends a test", async () => {
    let screen: AskScreen = { profiles: [], voices: [], message: "" };
    const saved: { profile: AskProfile | null } = { profile: null };
    let tested = "";
    window.streamCleric = {
      askScreen: async () => screen,
      askCreate: async () => {
        screen = viewOf(newAskProfile("ask"));
        return screen;
      },
      askSave: async (profile: AskProfile) => {
        saved.profile = profile;
        screen = viewOf(profile, screen.profiles[0]?.keySaved === true);
        return screen;
      },
      askDelete: async () => screen,
      askSetKey: async (_id: string, key: string) => {
        expect(key).toBe(SECRET);
        screen = viewOf(screen.profiles[0]?.profile ?? newAskProfile("ask"), true);
        return screen;
      },
      askTest: async (_id: string, question: string) => {
        tested = question;
        return screen;
      },
    } as unknown as StreamClericApi;

    const page = await render();
    expect(page.textContent).toContain("No answers yet.");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-create']")?.click();
    });
    const persona = page.querySelector<HTMLTextAreaElement>("[data-testid='ask-persona']");
    const output = page.querySelector<HTMLSelectElement>("[data-testid='ask-output']");
    expect(persona?.value).toBe(SAMPLE_PERSONA);
    expect(output?.value).toBe("audio");
    expect(page.querySelector<HTMLSelectElement>("[data-testid='ask-answerer']")?.value).toBe("builtin");
    expect(page.textContent).toContain("No key yet.");

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(persona, "You are a co-host who likes short answers.");
      persona?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-save']")?.click();
    });
    expect(saved.profile?.personas[0]?.prompt).toBe("You are a co-host who likes short answers.");
    expect(saved.profile?.output).toBe("audio");

    const key = page.querySelector<HTMLInputElement>("[data-testid='ask-key']");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(key, SECRET);
      key?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-key-save']")?.click();
    });
    expect(page.querySelector<HTMLInputElement>("[data-testid='ask-key']")?.value).toBe("");
    expect(page.textContent).not.toContain(SECRET);
    expect(page.textContent).toContain("A key is saved.");
    expect(page.querySelector("[data-testid='ask-import-config']")).toBeNull();
    expect(page.textContent).toContain("Settings → Integrations");

    const question = page.querySelector<HTMLInputElement>("[data-testid='ask-test-question']");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(question, "where is the dragon");
      question?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-test']")?.click();
    });
    expect(tested).toBe("where is the dragon");
  });

  it("previews an old answer config from Import", async () => {
    const imported: AskImportView = {
      found: true,
      command: "askjeeves",
      unknownKeys: ["extra_knob"],
      secretPresent: true,
      optInWasOn: true,
      hookCommand: "askjeeves",
      personaFile: "",
      hooks: ["Jeeves hook"],
      actions: [],
    };
    window.streamCleric = {
      askImportPreview: async (config: string) => {
        expect(config).toContain(SECRET);
        return imported;
      },
      askImportAccept: async () => ({ profiles: [], voices: [], message: "" }),
      askImportDiscard: async () => ({ profiles: [], voices: [], message: "" }),
      askPick: async () => `{\n  "command": "askjeeves",\n  "api_key": "${SECRET}"\n}\n`,
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(AskImportPanel));
    });
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='ask-import-config']")?.click();
    });
    expect(host?.textContent).toContain("Turn off the chat hook");
    expect(host?.textContent).toContain("Jeeves hook");
    expect(host?.textContent).toContain("extra_knob");
    expect(host?.textContent).not.toContain(SECRET);
  });

  it("clears the webhook secret and leaves it out of the page", async () => {
    const secret = "hook-secret-value-should-not-leak";
    let screen: AskScreen = { profiles: [], voices: [], message: "" };
    window.streamCleric = {
      askScreen: async () => screen,
      askCreate: async () => {
        screen = viewOf(newAskProfile("ask"));
        return screen;
      },
      askSave: async (profile: AskProfile) => {
        screen = viewOf(profile, false, screen.profiles[0]?.hookSaved === true);
        return screen;
      },
      askDelete: async () => screen,
      askSetKey: async () => screen,
      askSetHook: async () => {
        const profile = screen.profiles[0]?.profile ?? newAskProfile("ask");
        screen = viewOf(profile, false, true);
        return screen;
      },
      askTest: async () => screen,
      askImportPreview: async () => ({ found: false, command: "", unknownKeys: [], secretPresent: false, optInWasOn: false, hookCommand: "", personaFile: "", hooks: [], actions: [] }),
      askImportAccept: async () => screen,
      askImportDiscard: async () => screen,
      askPick: async () => null,
    } as unknown as StreamClericApi;
    const page = await render();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-create']")?.click();
    });
    const answerer = page.querySelector<HTMLSelectElement>("[data-testid='ask-answerer']");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      setter?.call(answerer, "webhook");
      answerer?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(page.textContent).toContain("Wait for the answer");
    expect(page.textContent).toContain("No webhook secret yet.");
    const field = page.querySelector<HTMLInputElement>("[data-testid='ask-hook']");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(field, secret);
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-hook-save']")?.click();
    });
    expect(page.querySelector<HTMLInputElement>("[data-testid='ask-hook']")?.value).toBe("");
    expect(page.textContent).not.toContain(secret);
    expect(page.textContent).toContain("A webhook secret is saved.");
  });

  it("splits More into What it says and How it runs", async () => {
    let screen: AskScreen = { profiles: [], voices: [], message: "" };
    window.streamCleric = {
      askScreen: async () => screen,
      askCreate: async () => {
        screen = viewOf(newAskProfile("ask"));
        return screen;
      },
      askSave: async (profile: AskProfile) => {
        screen = viewOf(profile);
        return screen;
      },
      askDelete: async () => screen,
      askSetKey: async () => screen,
      askTest: async () => screen,
    } as unknown as StreamClericApi;
    const page = await render();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-create']")?.click();
    });
    expect(page.querySelector("summary")).toBeNull();
    const says = page.querySelector<HTMLElement>("[data-testid='ask-pane-says']");
    const runs = page.querySelector<HTMLElement>("[data-testid='ask-pane-runs']");
    const key = page.querySelector<HTMLElement>("[data-testid='ask-pane-runs-key']");
    expect(says?.hasAttribute("hidden")).toBe(false);
    expect(runs?.hasAttribute("hidden")).toBe(true);
    expect(key?.hasAttribute("hidden")).toBe(true);
    expect(says?.textContent).toContain("Persona");
    expect(says?.textContent).toContain("Variety");
    expect(says?.textContent).toContain("Open Bot → Moderation");
    expect(runs?.textContent).toContain("Provider");
    expect(runs?.textContent).toContain("Spend");
    expect(runs?.textContent).toContain("Limits");
    expect(runs?.textContent).toContain("Keep a private daily log");
    expect(says?.textContent).not.toContain("Provider");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-tab-runs']")?.click();
    });
    expect(page.querySelector("[data-testid='ask-pane-says']")?.hasAttribute("hidden")).toBe(true);
    expect(page.querySelector("[data-testid='ask-pane-runs']")?.hasAttribute("hidden")).toBe(false);
    expect(page.querySelector("[data-testid='ask-pane-runs-key']")?.hasAttribute("hidden")).toBe(false);
    expect(page.querySelector("[data-testid='ask-pane-runs-key']")?.textContent).toContain("API key");
    expect(page.querySelector("[data-testid='ask-tab-runs']")?.getAttribute("aria-current")).toBe("page");
    expect(page.querySelector("[data-testid='ask-tab-says']")?.getAttribute("aria-current")).toBeNull();
  });
});
