// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotLibrary } from "../src/renderer/components/bot-library";
import { IDLE_BOT } from "../src/renderer/components/BotView";
import { defaultShoutout } from "../src/shared/bot-model";

/**
 * The Bot activity list shows who did each thing when an assistant did it
 * (#580). Every row a bot command invocation writes is signed
 * `synthetic:<label>` in its `by` field; that field was never shown, so the
 * signature lived only in the log file. It is shown now, and only for those
 * rows.
 */

function activity(log: { t: number; action: string; user: string; text: string; by: string }[]): string {
  return renderToStaticMarkup(
    createElement(BotLibrary, {
      state: { ...IDLE_BOT, log },
      busy: false,
      run: async () => true,
      setError: () => undefined,
      shoutout: defaultShoutout(),
      setShoutout: () => undefined,
      quoteImport: "",
      setQuoteImport: () => undefined,
      blockedWords: [],
      filtersReady: true,
      part: "moderation",
    }),
  );
}

const row = (action: string, user: string, text: string, by: string) => ({ t: 1, action, user, text, by });

describe("Bot activity", () => {
  it("shows the assistant's label on a row an assistant caused", () => {
    const html = activity([row("invoke", "clericbot", "fired !hello there", "synthetic:Cursor")]);
    expect(html).toContain("via assistant Cursor");
    expect(html).toContain("fired !hello there");
  });

  it("shows the label where the posting account is the channel's own, which is when it matters most", () => {
    // In channel mode the row's user is the streamer, so without the label the row reads as the streamer's own act.
    const html = activity([
      row("command", "examplechannel", "!hi", "synthetic:Late Night Helper"),
      row("invoke", "examplechannel", "fired !hi", "synthetic:Late Night Helper"),
    ]);
    expect(html.match(/via assistant Late Night Helper/g)).toHaveLength(2);
  });

  it("shows no label on a row the bot, a filter, or a chatter caused", () => {
    const html = activity([
      row("command", "ace", "!hello", "bot"),
      row("timeout", "troll", "link", "filter"),
      row("shoutout", "friend", "send: sent", "coolmod"),
      row("timer", "", "Ads (offline)", "bot"),
    ]);
    expect(html).not.toContain("via assistant");
    expect(html).not.toContain("synthetic:");
  });

  it("says the label is unknown when it was scrubbed to nothing", () => {
    const html = activity([row("invoke", "clericbot", "unknown-command !nope", "synthetic:")]);
    expect(html).toContain("via assistant unknown");
  });

  it("does not mistake an ordinary author that merely contains the word for a signature", () => {
    const html = activity([row("hook", "ace", "reader HTTP 200", "notsynthetic:Cursor")]);
    expect(html).not.toContain("via assistant");
  });
});
