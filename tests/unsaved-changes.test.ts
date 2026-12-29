// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { draftsEqual } from "../src/renderer/draft-equal";
import { allowAskLeave, setAskLeaveGuard } from "../src/renderer/ask-leave";
import { SAVED_FLASH_MS, UnsavedChangesBar } from "../src/renderer/components/UnsavedChangesBar";
import { useDirtyDraft } from "../src/renderer/components/useDirtyDraft";
import { useUnsavedLeave } from "../src/renderer/components/useUnsavedLeave";
import { AskView } from "../src/renderer/components/AskView";
import { ChatSettingsPanel } from "../src/renderer/components/ChatSettingsPanel";
import { EventAlertsView } from "../src/renderer/components/EventAlertsView";
import { newAskProfile, type AskProfile } from "../src/shared/ask-ai";
import { defaultAlertsFile, type AlertsFile } from "../src/shared/alerts";
import type { ChatSettingsView } from "../src/shared/chat-settings";
import type { AskScreen } from "../src/shared/ask-desk";
import type { StreamClericApi } from "../src/shared/api";

describe("draft compare", () => {
  it("ignores object key order and keeps array order", () => {
    expect(draftsEqual({ a: 1, b: { d: 2, c: [1, 2] } }, { b: { c: [1, 2], d: 2 }, a: 1 })).toBe(true);
    expect(draftsEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(draftsEqual([1, 2], [2, 1])).toBe(false);
    expect(draftsEqual({ a: undefined }, {})).toBe(true);
    expect(draftsEqual(Number.NaN, Number.NaN)).toBe(true);
    expect(draftsEqual(new Date(1), new Date(1))).toBe(true);
    expect(draftsEqual(new Date(1), new Date(2))).toBe(false);
  });

  it("reports a dirty draft from the hook", async () => {
    const host = mount();
    const root = createRoot(host);
    function Probe({ draft, saved }: { draft: { preset: string; model: string }; saved: { model: string; preset: string } }) {
      const dirty = useDirtyDraft(draft, saved);
      return createElement("span", { "data-testid": "dirty" }, dirty ? "dirty" : "clean");
    }
    const saved = { model: "grok", preset: "xai" };
    await act(async () => {
      root.render(createElement(Probe, { draft: { preset: "xai", model: "grok" }, saved }));
    });
    expect(host.querySelector("[data-testid='dirty']")?.textContent).toBe("clean");
    await act(async () => {
      root.render(createElement(Probe, { draft: { preset: "custom", model: "grok" }, saved }));
    });
    expect(host.querySelector("[data-testid='dirty']")?.textContent).toBe("dirty");
    await act(async () => root.unmount());
    host.remove();
  });
});

describe("unsaved changes bar", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    setAskLeaveGuard(null);
  });

  function render(node: ReturnType<typeof createElement>): HTMLDivElement {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root?.render(node));
    return host;
  }

  function BarHarness({
    onSave,
    onDiscard,
  }: {
    onSave: () => Promise<void>;
    onDiscard: () => void;
  }) {
    const [dirty, setDirty] = useState(true);
    return createElement(UnsavedChangesBar, {
      dirty,
      onSave: async () => {
        await onSave();
        setDirty(false);
      },
      onDiscard: () => {
        onDiscard();
        setDirty(false);
      },
    });
  }

  it("stays hidden while the draft matches, then slides in", () => {
    const page = render(createElement(UnsavedChangesBar, {
      dirty: false,
      onSave: async () => undefined,
      onDiscard: () => undefined,
    }));
    expect(page.querySelector("[data-testid='unsaved-bar']")).toBeNull();
    act(() => {
      root?.render(createElement(UnsavedChangesBar, {
        dirty: true,
        onSave: async () => undefined,
        onDiscard: () => undefined,
      }));
    });
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
    expect(page.querySelector("[data-testid='unsaved-save']")?.className).toContain("primary");
    expect(page.querySelector("[data-testid='unsaved-discard']")?.className).toContain("ghost");
  });

  it("saves, shows Saved, then hides", async () => {
    vi.useFakeTimers();
    let saved = 0;
    const page = render(createElement(BarHarness, {
      onSave: async () => {
        saved += 1;
      },
      onDiscard: () => undefined,
    }));
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='unsaved-save']")?.click();
    });
    expect(saved).toBe(1);
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Saved");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVED_FLASH_MS);
    });
    expect(page.querySelector("[data-testid='unsaved-bar']")).toBeNull();
    vi.useRealTimers();
  });

  it("discards without saving", async () => {
    let discarded = 0;
    let saved = 0;
    const page = render(createElement(BarHarness, {
      onSave: async () => {
        saved += 1;
      },
      onDiscard: () => {
        discarded += 1;
      },
    }));
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='unsaved-discard']")?.click();
    });
    expect(discarded).toBe(1);
    expect(saved).toBe(0);
    expect(page.querySelector("[data-testid='unsaved-bar']")).toBeNull();
  });

  it("shows a save error in the bar and keeps the draft", async () => {
    const page = render(createElement(UnsavedChangesBar, {
      dirty: true,
      onSave: async () => {
        throw new Error("Type a name.");
      },
      onDiscard: () => undefined,
    }));
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='unsaved-save']")?.click();
    });
    expect(page.querySelector("[data-testid='unsaved-error']")?.textContent).toBe("Type a name.");
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
  });

  it("saves from Ctrl+S and Command+S while the bar is showing", async () => {
    let saved = 0;
    const page = render(createElement(UnsavedChangesBar, {
      dirty: true,
      onSave: async () => {
        saved += 1;
      },
      onDiscard: () => undefined,
    }));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }));
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(saved).toBe(2);
    expect(page.querySelector("[data-testid='unsaved-bar']")).not.toBeNull();
  });

  it("does not save from Ctrl+S while the leave dialog is open", async () => {
    let saved = 0;
    const page = render(createElement(UnsavedChangesBar, {
      dirty: true,
      suspendShortcut: true,
      onSave: async () => {
        saved += 1;
      },
      onDiscard: () => undefined,
    }));
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(saved).toBe(0);
    expect(page.querySelector("[data-testid='unsaved-bar']")).not.toBeNull();
  });
});

describe("navigation guard", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    setAskLeaveGuard(null);
    delete window.streamCleric;
  });

  async function render(node: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(node);
    });
    return host;
  }

  function setControl(element: HTMLInputElement | HTMLSelectElement | null, value: string): void {
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
    element?.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  }

  it("asks to save, discard, or cancel before leaving", async () => {
    let proceeded = false;
    let cancelled = false;
    let saved = 0;
    function Page() {
      const [dirty, setDirty] = useState(true);
      const leave = useUnsavedLeave({
        dirty,
        onSave: async () => {
          saved += 1;
          setDirty(false);
        },
      });
      return createElement(
        "div",
        null,
        createElement("button", {
          type: "button",
          "data-testid": "go",
          onClick: () => leave.guard(() => { proceeded = true; }),
        }, "Go"),
        leave.dialog,
      );
    }
    const page = await render(createElement(Page));
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='go']")?.click();
    });
    expect(page.textContent).toContain("Save changes before leaving?");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-cancel']")?.click();
    });
    expect(proceeded).toBe(false);
    expect(page.textContent).not.toContain("Save changes before leaving?");

    await act(async () => {
      allowAskLeave(() => { proceeded = true; }, () => { cancelled = true; });
    });
    expect(page.textContent).toContain("Save changes before leaving?");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-discard']")?.click();
    });
    expect(proceeded).toBe(true);
    expect(cancelled).toBe(false);
    expect(saved).toBe(0);

    proceeded = false;
    await act(async () => {
      root?.render(createElement(Page));
    });
    await act(async () => {
      allowAskLeave(() => { proceeded = true; }, () => { cancelled = true; });
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-save']")?.click();
    });
    expect(saved).toBe(1);
    expect(proceeded).toBe(true);
  });

  it("answers a second leave request immediately and keeps the first dialog", async () => {
    let first = false;
    let second = false;
    let secondCancelled = false;
    function Page() {
      const leave = useUnsavedLeave({ dirty: true, onSave: async () => undefined });
      return createElement(
        "div",
        null,
        createElement("button", {
          type: "button",
          "data-testid": "go",
          onClick: () => leave.guard(() => { first = true; }),
        }, "Go"),
        leave.dialog,
      );
    }
    const page = await render(createElement(Page));
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='go']")?.click();
    });
    await act(async () => {
      allowAskLeave(() => { second = true; }, () => { secondCancelled = true; });
    });
    expect(second).toBe(false);
    expect(secondCancelled).toBe(true);
    expect(page.textContent).toContain("Save changes before leaving?");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-save']")?.click();
    });
    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it("disables the leave dialog's Save while a caller rule holds it", async () => {
    function Page({ saveDisabled }: { saveDisabled: boolean }) {
      const leave = useUnsavedLeave({ dirty: true, onSave: async () => undefined, saveDisabled });
      return createElement(
        "div",
        null,
        createElement("button", {
          type: "button",
          "data-testid": "go",
          onClick: () => leave.guard(() => undefined),
        }, "Go"),
        leave.dialog,
      );
    }
    const page = await render(createElement(Page, { saveDisabled: true }));
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='go']")?.click();
    });
    expect(page.querySelector<HTMLButtonElement>("[data-testid='leave-save']")?.disabled).toBe(true);

    await act(async () => {
      root?.render(createElement(Page, { saveDisabled: false }));
    });
    expect(page.querySelector<HTMLButtonElement>("[data-testid='leave-save']")?.disabled).toBe(false);
  });

  it("saves the Ask provider fields from the bar and guards leaving", async () => {
    const saved: AskProfile[] = [];
    const screen: AskScreen = {
      profiles: [{
        profile: newAskProfile("ask"),
        keySaved: false,
        hookSaved: false,
        voiceNote: "",
        spend: { spent: 0, remaining: null, warn: false },
        status: "",
        recall: { exchanges: 0, facts: [] },
      }],
      voices: [],
      message: "",
    };
    window.streamCleric = {
      askSave: async (profile: AskProfile) => {
        saved.push(profile);
        screen.profiles[0] = { ...screen.profiles[0]!, profile };
        return screen;
      },
      askSetKey: async () => screen,
      askSetHook: async () => screen,
      askMemory: async () => screen,
    } as unknown as StreamClericApi;
    const page = await render(createElement(AskView, { initial: screen }));
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
    });
    expect(page.querySelector("[data-testid='unsaved-bar']")).toBeNull();

    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-preset']"), "custom");
    });
    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-base-url']"), "https://example.test/v1");
    });
    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-model']"), "grok-test");
    });
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");

    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='unsaved-discard']")?.click();
    });
    expect(page.querySelector<HTMLSelectElement>("[data-testid='ask-preset']")?.value).toBe("xai");
    expect(page.querySelector<HTMLInputElement>("[data-testid='ask-model']")?.value).toBe("");
    expect(page.querySelector("[data-testid='unsaved-bar']")).toBeNull();
    expect(saved).toEqual([]);

    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-preset']"), "custom");
      setControl(page.querySelector("[data-testid='ask-model']"), "grok-test");
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true }));
    });
    expect(saved.at(-1)?.preset).toBe("custom");
    expect(saved.at(-1)?.model).toBe("grok-test");
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Saved");

    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-model']"), "grok-next");
    });
    let proceeded = false;
    let cancelled = false;
    await act(async () => {
      allowAskLeave(() => { proceeded = true; }, () => { cancelled = true; });
    });
    expect(page.textContent).toContain("Save changes before leaving?");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-cancel']")?.click();
    });
    expect(proceeded).toBe(false);
    expect(cancelled).toBe(true);
    expect(page.querySelector("[data-testid='ask-sheet']")).not.toBeNull();

    cancelled = false;
    await act(async () => {
      allowAskLeave(() => { proceeded = true; }, () => { cancelled = true; });
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-save']")?.click();
    });
    expect(saved.at(-1)?.model).toBe("grok-next");
    expect(proceeded).toBe(true);
    expect(cancelled).toBe(false);
  });

  it("guards alert drafts the same way and keeps the row Save button", async () => {
    const screen = defaultAlertsFile();
    const follow = screen.alerts.find((alert) => alert.kind === "follow");
    if (!follow) throw new Error("missing follow alert");
    follow.enabled = true;
    const stored: string[] = [];
    window.streamCleric = {
      alertOverlayStatus: async () => ({ connected: false, count: 0 }),
      onEvent: () => () => undefined,
      saveEventAlerts: async (file: AlertsFile) => {
        stored.push(file.alerts.find((alert) => alert.kind === "follow")?.template ?? "");
        return file;
      },
    } as unknown as StreamClericApi;
    const page = await render(createElement(EventAlertsView, {
      screen,
      missingScopes: [],
      onChange: () => undefined,
    }));
    const input = [...page.querySelectorAll("input")].find((node) => node.value === follow.template);
    if (!(input instanceof HTMLInputElement)) throw new Error("missing template");
    await act(async () => setControl(input, "Hello there"));
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
    expect(page.textContent).toContain("Save");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='unsaved-save']")?.click();
    });
    expect(stored).toEqual(["Hello there"]);
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Saved");

    const template = [...page.querySelectorAll("input")].find((node) => node.value === "Hello there");
    await act(async () => setControl(template instanceof HTMLInputElement ? template : null, "Changed again"));
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
    let proceeded = false;
    await act(async () => {
      allowAskLeave(() => { proceeded = true; });
    });
    expect(page.textContent).toContain("Save changes before leaving?");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-discard']")?.click();
    });
    expect(proceeded).toBe(true);
  });

  it("toggling an alert's Enabled checkbox persists only that flag and keeps every draft edit unsaved", async () => {
    const screen = defaultAlertsFile();
    const follow = screen.alerts.find((alert) => alert.kind === "follow");
    const sub = screen.alerts.find((alert) => alert.kind === "sub");
    if (!follow || !sub) throw new Error("missing alerts");
    follow.enabled = true;
    const savedFiles: AlertsFile[] = [];
    window.streamCleric = {
      alertOverlayStatus: async () => ({ connected: false, count: 0 }),
      onEvent: () => () => undefined,
      saveEventAlerts: async (file: AlertsFile) => {
        savedFiles.push(JSON.parse(JSON.stringify(file)) as AlertsFile);
        return file;
      },
    } as unknown as StreamClericApi;
    const page = await render(createElement(EventAlertsView, {
      screen,
      missingScopes: [],
      onChange: () => undefined,
    }));
    const sectionFor = (label: string) => {
      const section = [...page.querySelectorAll("details")].find((node) => node.querySelector("summary")?.textContent?.startsWith(label));
      if (!section) throw new Error(`missing ${label} section`);
      return section;
    };
    const templateInput = (section: Element, value: string) => {
      const input = [...section.querySelectorAll("input")].find((node) => node.value === value);
      if (!(input instanceof HTMLInputElement)) throw new Error("missing template input");
      return input;
    };
    // Unsaved edits on another alert (Follow) and on the alert being toggled (Subscription).
    await act(async () => setControl(templateInput(sectionFor("Follow"), follow.template), "Half-edited follow"));
    await act(async () => setControl(templateInput(sectionFor("Subscription"), sub.template), "Half-edited sub"));
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");

    const enabledBox = sectionFor("Subscription").querySelector<HTMLInputElement>("input[type='checkbox']");
    if (!enabledBox) throw new Error("missing Enabled checkbox");
    expect(enabledBox.checked).toBe(false);
    await act(async () => {
      enabledBox.click();
    });

    // The persisted file differs from the saved state only in Subscription's enabled flag.
    expect(savedFiles).toHaveLength(1);
    const persisted = savedFiles[0]!;
    for (const alert of persisted.alerts) {
      const original = screen.alerts.find((item) => item.kind === alert.kind)!;
      if (alert.kind === "sub") expect(alert).toEqual({ ...original, enabled: true });
      else expect(alert).toEqual(original);
    }
    // Both half-edits are still drafts: the bar stays, and the fields keep their edited text.
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
    expect(templateInput(sectionFor("Follow"), "Half-edited follow")).toBeTruthy();
    expect(templateInput(sectionFor("Subscription"), "Half-edited sub")).toBeTruthy();
    expect(sectionFor("Subscription").querySelector<HTMLInputElement>("input[type='checkbox']")?.checked).toBe(true);
    // Discard still recovers the saved values (with the toggle kept, since it was saved).
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='unsaved-discard']")?.click();
    });
    expect(page.querySelector("[data-testid='unsaved-bar']")).toBeNull();
    expect(templateInput(sectionFor("Follow"), follow.template)).toBeTruthy();
    expect(templateInput(sectionFor("Subscription"), sub.template)).toBeTruthy();
  });

  it("guards chat settings and still has Save chat settings", async () => {
    const settings: ChatSettingsView = {
      slowMode: false,
      slowModeWaitSeconds: 30,
      followerMode: false,
      followerModeDurationMinutes: 0,
      subscriberMode: false,
      emoteMode: false,
      uniqueChatMode: false,
      nonModeratorChatDelay: false,
      nonModeratorChatDelaySeconds: null,
    };
    const patches: unknown[] = [];
    window.streamCleric = {
      updateChatSettings: async (patch: unknown) => {
        patches.push(patch);
      },
    } as unknown as StreamClericApi;
    const page = await render(createElement(ChatSettingsPanel, { settings, canManage: true }));
    expect(page.textContent).toContain("Save chat settings");
    const box = page.querySelector<HTMLInputElement>("input[type='checkbox']");
    await act(async () => {
      box?.click();
    });
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='unsaved-discard']")?.click();
    });
    expect(page.querySelector<HTMLInputElement>("input[type='checkbox']")?.checked).toBe(false);
    expect(page.querySelector("[data-testid='unsaved-bar']")).toBeNull();

    await act(async () => {
      page.querySelector<HTMLInputElement>("input[type='checkbox']")?.click();
    });
    await act(async () => {
      [...page.querySelectorAll("button")].find((node) => node.textContent === "Save chat settings")?.click();
    });
    expect(patches).toEqual([expect.objectContaining({ slowMode: true })]);
  });

  it("treats a dirty chat draft that already matches Twitch as saved", async () => {
    const initial: ChatSettingsView = {
      slowMode: false,
      slowModeWaitSeconds: 30,
      followerMode: false,
      followerModeDurationMinutes: 0,
      subscriberMode: false,
      emoteMode: false,
      uniqueChatMode: false,
      nonModeratorChatDelay: false,
      nonModeratorChatDelaySeconds: null,
    };
    const caughtUp: ChatSettingsView = { ...initial, slowMode: true };
    window.streamCleric = {
      updateChatSettings: async () => {
        throw new Error("should not send");
      },
    } as unknown as StreamClericApi;
    const page = await render(createElement(ChatSettingsPanel, { settings: initial, canManage: true }));
    await act(async () => {
      page.querySelector<HTMLInputElement>("input[type='checkbox']")?.click();
    });
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
    await act(async () => {
      root?.render(createElement(ChatSettingsPanel, { settings: caughtUp, canManage: true }));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='unsaved-save']")?.click();
    });
    expect(page.textContent).not.toContain("Nothing changed yet.");
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Saved");
  });

  it("does not patch a field another moderator changed while a draft was dirty", async () => {
    const initial: ChatSettingsView = {
      slowMode: true,
      slowModeWaitSeconds: 30,
      followerMode: false,
      followerModeDurationMinutes: 0,
      subscriberMode: false,
      emoteMode: false,
      uniqueChatMode: false,
      nonModeratorChatDelay: false,
      nonModeratorChatDelaySeconds: null,
    };
    // Subscriber-only was turned on elsewhere after the draft was taken.
    const moved: ChatSettingsView = { ...initial, subscriberMode: true };
    const patches: unknown[] = [];
    window.streamCleric = {
      updateChatSettings: async (patch: unknown) => {
        patches.push(patch);
      },
    } as unknown as StreamClericApi;
    const page = await render(createElement(ChatSettingsPanel, { settings: initial, canManage: true }));
    const wait = page.querySelector<HTMLInputElement>("input[aria-label='Slow mode wait, seconds']");
    await act(async () => setControl(wait, "60"));
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
    await act(async () => {
      root?.render(createElement(ChatSettingsPanel, { settings: moved, canManage: true }));
    });
    await act(async () => {
      [...page.querySelectorAll("button")].find((node) => node.textContent === "Save chat settings")?.click();
    });
    // Only the slow-wait edit the user actually made is sent; the untouched
    // subscriberMode keeps the other moderator's new value.
    expect(patches).toEqual([{ slowMode: true, slowModeWaitSeconds: 60 }]);
  });

  it("names the slow mode wait instead of sending NaN when the box is cleared", async () => {
    const settings: ChatSettingsView = {
      slowMode: true,
      slowModeWaitSeconds: 30,
      followerMode: false,
      followerModeDurationMinutes: 0,
      subscriberMode: false,
      emoteMode: false,
      uniqueChatMode: false,
      nonModeratorChatDelay: false,
      nonModeratorChatDelaySeconds: null,
    };
    const patches: unknown[] = [];
    window.streamCleric = {
      updateChatSettings: async (patch: unknown) => {
        patches.push(patch);
      },
    } as unknown as StreamClericApi;
    const page = await render(createElement(ChatSettingsPanel, { settings, canManage: true }));
    const wait = page.querySelector<HTMLInputElement>("input[aria-label='Slow mode wait, seconds']");
    await act(async () => setControl(wait, ""));
    await act(async () => {
      [...page.querySelectorAll("button")].find((node) => node.textContent === "Save chat settings")?.click();
    });
    expect(patches).toEqual([]);
    expect(page.textContent).toContain("Slow mode wait needs a whole number");
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
  });

  it("names the minimum follow time instead of sending NaN when the box is cleared", async () => {
    const settings: ChatSettingsView = {
      slowMode: false,
      slowModeWaitSeconds: 30,
      followerMode: true,
      followerModeDurationMinutes: 10,
      subscriberMode: false,
      emoteMode: false,
      uniqueChatMode: false,
      nonModeratorChatDelay: false,
      nonModeratorChatDelaySeconds: null,
    };
    const patches: unknown[] = [];
    window.streamCleric = {
      updateChatSettings: async (patch: unknown) => {
        patches.push(patch);
      },
    } as unknown as StreamClericApi;
    const page = await render(createElement(ChatSettingsPanel, { settings, canManage: true }));
    const minutes = page.querySelector<HTMLInputElement>("input[aria-label='Minimum follow time, minutes']");
    await act(async () => setControl(minutes, ""));
    await act(async () => {
      [...page.querySelectorAll("button")].find((node) => node.textContent === "Save chat settings")?.click();
    });
    expect(patches).toEqual([]);
    expect(page.textContent).toContain("Minimum follow time needs a whole number");
  });
});

function mount(): HTMLDivElement {
  const host = document.createElement("div");
  document.body.append(host);
  return host;
}
