// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AskView } from "../src/renderer/components/AskView";
import { newAskProfile, SAMPLE_PERSONA, type AskProfile } from "../src/shared/ask-ai";
import type { AskImportView, AskScreen } from "../src/shared/ask-desk";
import type { StreamClericApi } from "../src/shared/api";

const SECRET = "xai-secret-value-should-not-leak";

function viewOf(profile: AskProfile, keySaved = false): AskScreen {
  return {
    profiles: [{ profile, keySaved, voiceNote: "", spend: { spent: 0, remaining: null, warn: false }, status: "" }],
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

  it("saves a persona, clears the key, previews an import, and sends a test", async () => {
    let screen: AskScreen = { profiles: [], voices: [], message: "" };
    const saved: { profile: AskProfile | null } = { profile: null };
    let tested = "";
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
      askImportPreview: async (config: string) => {
        expect(config).toContain(SECRET);
        return imported;
      },
      askImportAccept: async () => screen,
      askImportDiscard: async () => screen,
      askPick: async () => `{\n  "command": "askjeeves",\n  "api_key": "${SECRET}"\n}\n`,
    } as unknown as StreamClericApi;

    const page = await render();
    expect(page.textContent).toContain("No Ask profile yet.");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-create']")?.click();
    });
    const persona = page.querySelector<HTMLTextAreaElement>("[data-testid='ask-persona']");
    const output = page.querySelector<HTMLSelectElement>("[data-testid='ask-output']");
    expect(persona?.value).toBe(SAMPLE_PERSONA);
    expect(output?.value).toBe("audio");
    expect(page.textContent).toContain("No key yet.");

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(persona, "You are a co-host who likes short answers.");
      persona?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-save']")?.click();
    });
    expect(saved.profile?.persona).toBe("You are a co-host who likes short answers.");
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

    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-import-config']")?.click();
    });
    expect(page.textContent).toContain("Turn off the chat hook");
    expect(page.textContent).toContain("Jeeves hook");
    expect(page.textContent).toContain("extra_knob");
    expect(page.textContent).not.toContain(SECRET);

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
});
