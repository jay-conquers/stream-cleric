// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { BlockedWords, compileBlockedWords, draftFromBlacklist, type BlockedWord } from "../src/renderer/components/bot-library";

const mixed: BlockedWord[] = [
  { word: "spam", action: "delete", timeoutSec: 30 },
  { word: "slur", action: "ban", timeoutSec: 60 },
  { word: "shout", action: "timeout", timeoutSec: 120 },
];

describe("blocked words", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("keeps a mixed list unchanged when it is saved without edits", async () => {
    const draft = draftFromBlacklist(mixed);
    expect(compileBlockedWords(draft.rules, draft.action, draft.timeoutSec)).toEqual(mixed);

    const saved: BlockedWord[][] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(BlockedWords, {
        blacklist: mixed,
        ready: true,
        busy: false,
        onSave: (blacklist) => saved.push(blacklist),
      }));
    });
    expect(host.querySelector("textarea")?.value).toBe("spam\nslur\nshout");
    expect(host.textContent).toContain("Change one word");
    await act(async () => {
      [...host!.querySelectorAll("button")].find((button) => button.textContent === "Save blocked words")?.click();
    });
    expect(saved).toEqual([mixed]);
  });
});
