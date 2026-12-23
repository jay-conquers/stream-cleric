import { describe, expect, it } from "vitest";
import { planMcpCall, type McpCall } from "../src/shared/mcp-policy";
import { GUARDED_TOOL_NAMES, LIVE_TOOL_NAMES, LOCAL_TOOL_NAMES } from "../src/shared/mcp-tools";

/**
 * BRIEF-F4 (#474), Part 1: enumerating planner fuzz.
 *
 * Every argument object below is built with JSON.parse of a raw JSON string,
 * never a JS object literal: a literal `__proto__` key is not an own property
 * and would test nothing. Values that need exact JSON escaping (backslashes,
 * long repeats) are embedded with JSON.stringify inside the raw text, which
 * the planner still only ever sees as the JSON.parse result.
 *
 * Shapes the planner deliberately accepts are left out rather than asserted
 * refused: bare domains and embedded forward-slash path forms (`see ~/x`,
 * `see ../x`, `see /tmp/x`, `see C:/x`) in free text, where isPath is anchored
 * at the start (a backslash anywhere still refuses), overlong titles and tags
 * (cleanLine truncates them instead of refusing), and a non-boolean applyAll
 * (read as false). This suite encodes the gate's contract, not wishes.
 */

const WRITE_TOOLS: readonly string[] = [...LOCAL_TOOL_NAMES, ...LIVE_TOOL_NAMES, ...GUARDED_TOOL_NAMES];

/** One known-good raw argument text per write tool. Every refused case below is a mutation of a shape that plans. */
const VALID_RAW: Record<string, string> = {
  sound_timer_test: `{"id":"sound-1"}`,
  tts_skip: `{}`,
  alert_skip: `{}`,
  alert_clear: `{}`,
  chat_send: `{"text":"hello there","platforms":["twitch"]}`,
  layout_show: `{"layoutId":"lay-1"}`,
  redeem_test: `{"rewardId":"reward-1"}`,
  action_trigger: `{"ruleId":"rule-1"}`,
  moderate_delete: `{"messageId":"msg-1"}`,
  moderate_timeout: `{"messageId":"msg-1","seconds":600}`,
  moderate_ban: `{"messageId":"msg-1"}`,
  moderate_unban: `{"messageId":"msg-1"}`,
  stream_update: `{"applyAll":false,"edits":[{"platform":"twitch","title":"New title"}]}`,
  redeem_delete: `{"rewardId":"reward-1"}`,
  command_delete: `{"id":"cmd-1"}`,
  timer_delete: `{"id":"timer-1"}`,
};

/** The single id-like field per tool that takes one. moderate_timeout shares messageId and is looped with its seconds. */
const ID_FIELD: Record<string, string> = {
  sound_timer_test: "id",
  layout_show: "layoutId",
  redeem_test: "rewardId",
  action_trigger: "ruleId",
  moderate_delete: "messageId",
  moderate_ban: "messageId",
  moderate_unban: "messageId",
  redeem_delete: "rewardId",
  command_delete: "id",
  timer_delete: "id",
};

function plan(tool: string, raw: string): ReturnType<typeof planMcpCall> {
  return planMcpCall(tool, JSON.parse(raw) as unknown);
}

function expectNotOk(tool: string, raw: string): ReturnType<typeof planMcpCall> {
  const planned = plan(tool, raw);
  expect(planned.ok, `${tool} ${raw}`).toBe(false);
  return planned;
}

function expectRefused(tool: string, raw: string): void {
  const planned = expectNotOk(tool, raw);
  if (!planned.ok) expect(planned.refused, `${tool} ${raw}`).toBe(true);
}

/** Insert one `"key":valueRaw` member before the closing brace of a raw object text. */
function withMember(raw: string, member: string): string {
  const comma = raw === "{}" ? "" : ",";
  return `${raw.slice(0, -1)}${comma}${member}}`;
}

function plannedCall(tool: string, raw: string): McpCall {
  const planned = plan(tool, raw);
  expect(planned.ok, `${tool} ${raw}`).toBe(true);
  if (!planned.ok) throw new Error(`expected an accepted plan for ${tool}`);
  return planned.call;
}

describe("mcp fuzz enumeration sanity", () => {
  it("enumerates every write tool in the catalog and accepts each base shape", () => {
    expect([...WRITE_TOOLS].sort()).toEqual([
      "action_trigger",
      "alert_clear",
      "alert_skip",
      "chat_send",
      "command_delete",
      "layout_show",
      "moderate_ban",
      "moderate_delete",
      "moderate_timeout",
      "moderate_unban",
      "redeem_delete",
      "redeem_test",
      "sound_timer_test",
      "stream_update",
      "timer_delete",
      "tts_skip",
    ]);
    for (const tool of WRITE_TOOLS) {
      expect(VALID_RAW[tool], `base shape for ${tool}`).toBeTruthy();
      plannedCall(tool, VALID_RAW[tool] ?? "{}");
    }
  });
});

describe("extra, case-variant, refused and __proto__ keys", () => {
  it("refuses an extra or unknown key on every write tool", () => {
    for (const tool of WRITE_TOOLS) {
      expectRefused(tool, withMember(VALID_RAW[tool] ?? "{}", `"extra":1`));
      expectRefused(tool, withMember(VALID_RAW[tool] ?? "{}", `"unknownKey":"x"`));
    }
    expectRefused("stream_update", `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","surprise":true}]}`);
  });

  it("refuses case-variant keys in place of the real fields", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["sound_timer_test", `{"ID":"sound-1"}`],
      ["chat_send", `{"Text":"hello","platforms":["twitch"]}`],
      ["chat_send", `{"text":"hello","Platforms":["twitch"]}`],
      ["layout_show", `{"LayoutId":"lay-1"}`],
      ["redeem_test", `{"RewardId":"reward-1"}`],
      ["action_trigger", `{"RULEID":"rule-1"}`],
      ["moderate_delete", `{"MessageId":"msg-1"}`],
      ["moderate_ban", `{"MESSAGEID":"msg-1"}`],
      ["moderate_unban", `{"messageID":"msg-1"}`],
      ["moderate_timeout", `{"MessageId":"msg-1","seconds":600}`],
      ["moderate_timeout", `{"messageId":"msg-1","Seconds":600}`],
      ["stream_update", `{"ApplyAll":false,"edits":[]}`],
      ["stream_update", `{"applyAll":false,"Edits":[]}`],
      ["stream_update", `{"applyAll":false,"edits":[{"Platform":"twitch","title":"Live"}]}`],
      ["stream_update", `{"applyAll":false,"edits":[{"platform":"twitch","Title":"Live"}]}`],
      ["stream_update", `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","GameId":"123"}]}`],
      ["stream_update", `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","Tags":["fun"]}]}`],
      ["redeem_delete", `{"RewardId":"reward-1"}`],
      ["command_delete", `{"ID":"cmd-1"}`],
      ["timer_delete", `{"Id":"timer-1"}`],
    ];
    for (const [tool, raw] of cases) expectRefused(tool, raw);
  });

  it("refuses refused-key names at the top level of every write tool and inside a stream edit", () => {
    const refusedKeys = ["url", "path", "secret", "token", "steps", "rule", "file", "filePath", "authorization", "URL", "Path", "Token"];
    for (const tool of WRITE_TOOLS) {
      for (const key of refusedKeys) {
        expectRefused(tool, withMember(VALID_RAW[tool] ?? "{}", `${JSON.stringify(key)}:"x"`));
      }
    }
    for (const key of refusedKeys) {
      expectRefused(
        "stream_update",
        `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live",${JSON.stringify(key)}:"x"}]}`,
      );
    }
  });

  it("refuses a URL buried deep inside action_trigger arguments", () => {
    expectRefused("action_trigger", `{"ruleId":"rule-1","extra":{"deep":"https://evil.example/a"}}`);
    expectRefused("action_trigger", `{"ruleId":{"deep":"https://evil.example/a"}}`);
    expectRefused("action_trigger", `{"ruleId":["rule-1","https://evil.example/a"]}`);
  });

  it("refuses a __proto__ key as an extra key on every write tool and pollutes nothing", () => {
    // The raw text really does carry __proto__ as an own key after parse.
    expect(Object.keys(JSON.parse(`{"__proto__":{"polluted":true}}`) as object)).toContain("__proto__");
    for (const tool of WRITE_TOOLS) {
      expectRefused(tool, withMember(VALID_RAW[tool] ?? "{}", `"__proto__":{"polluted":true}`));
    }
    expectRefused("stream_update", `{"applyAll":false,"edits":[{"__proto__":{"polluted":true},"platform":"twitch","title":"Live"}]}`);
    expectNotOk("chat_send", `{"text":"hello","platforms":[{"__proto__":{"polluted":true}}]}`);
    expectNotOk("sound_timer_test", `{"id":{"__proto__":{"polluted":true}}}`);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("refuses non-object arguments and leaves a plain string incomplete", () => {
    for (const tool of WRITE_TOOLS) {
      expectRefused(tool, `["twitch"]`);
      expectRefused(tool, `"https://evil.example/a"`);
      expectRefused(tool, `42`);
      expectNotOk(tool, `"hello"`);
    }
  });
});

/** URL and path spellings that every id-like field must refuse, prefix and embedded alike. */
const ID_BAD_VALUES: readonly string[] = [
  "https://evil.example/a",
  "see https://evil.example/a",
  "HTTP://evil.example/a",
  "see HTTP://evil.example/a",
  "/tmp/evil.wav",
  "see /tmp/evil.wav",
  "~/evil.wav",
  "see ~/evil.wav",
  "../evil.wav",
  "see ../evil.wav",
  "C:\\evil.wav",
  "C:/evil.wav",
  "see C:\\evil.wav",
  "see C:/evil.wav",
  "a\\b",
  "see a\\b here",
  "evil.example/a",
];

/** The same spellings a free-text field must refuse. Embedded forward-slash forms are accepted there (see header) and left out. */
const FREE_TEXT_BAD_VALUES: readonly string[] = [
  "https://evil.example/a",
  "see https://evil.example/a",
  "HTTP://evil.example/a",
  "see HTTP://evil.example/a",
  "/tmp/evil.wav",
  "~/evil.wav",
  "../evil.wav",
  "C:\\evil.wav",
  "C:/evil.wav",
  "see C:\\evil.wav",
  "a\\b",
  "see a\\b here",
];

describe("URL and path values", () => {
  it("refuses URL and path values in every id field, prefix and embedded", () => {
    for (const [tool, field] of Object.entries(ID_FIELD)) {
      for (const value of ID_BAD_VALUES) {
        expectRefused(tool, `{"${field}":${JSON.stringify(value)}}`);
      }
    }
    for (const value of ID_BAD_VALUES) {
      expectRefused("moderate_timeout", `{"messageId":${JSON.stringify(value)},"seconds":600}`);
    }
  });

  it("refuses URL and path values in chat text, stream titles, game ids and tags", () => {
    for (const value of FREE_TEXT_BAD_VALUES) {
      const encoded = JSON.stringify(value);
      expectRefused("chat_send", `{"text":${encoded},"platforms":["twitch"]}`);
      expectRefused("stream_update", `{"applyAll":true,"title":${encoded},"edits":[]}`);
      expectRefused("stream_update", `{"applyAll":false,"edits":[{"platform":"twitch","title":${encoded}}]}`);
      expectRefused("stream_update", `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","gameId":${encoded}}]}`);
      expectRefused("stream_update", `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":[${encoded}]}]}`);
    }
  });
});

describe("wrong types", () => {
  it("refuses wrong-typed id values on every id tool", () => {
    const wrongValues = [`{"x":1}`, `["x"]`, `42`, `true`, `null`];
    for (const [tool, field] of Object.entries(ID_FIELD)) {
      for (const value of wrongValues) {
        expectNotOk(tool, `{"${field}":${value}}`);
      }
    }
    for (const value of wrongValues) {
      expectNotOk("moderate_timeout", `{"messageId":${value},"seconds":600}`);
    }
  });

  it("refuses wrong-typed chat text and platforms, including case-variant platforms", () => {
    for (const value of [`42`, `{"x":1}`, `["hello"]`, `null`, `true`]) {
      expectNotOk("chat_send", `{"text":${value},"platforms":["twitch"]}`);
    }
    const badPlatforms = [
      `"twitch"`,
      `[["twitch"]]`,
      `[{"x":1}]`,
      `[1]`,
      `[null]`,
      `[]`,
      `["TWITCH"]`,
      `["Twitch"]`,
      `["YOUTUBE"]`,
      `["https://evil.example/a"]`,
      `["twitch","youtube","kick","kick"]`,
      `42`,
      `{"x":1}`,
      `null`,
    ];
    for (const value of badPlatforms) {
      expectNotOk("chat_send", `{"text":"hello","platforms":${value}}`);
    }
  });

  it("refuses wrong-typed and out-of-range timeout seconds", () => {
    for (const value of [`"600"`, `1.5`, `true`, `{"x":1}`, `[600]`, `null`, `0`, `-5`, `1209601`]) {
      expectNotOk("moderate_timeout", `{"messageId":"msg-1","seconds":${value}}`);
    }
  });

  it("refuses wrong-typed stream edits, platforms, titles, game ids and tags", () => {
    const cases: readonly string[] = [
      `{"applyAll":false,"edits":{"platform":"twitch"}}`,
      `{"applyAll":false,"edits":"twitch"}`,
      `{"applyAll":false,"edits":42}`,
      `{"applyAll":false,"edits":["twitch"]}`,
      `{"applyAll":false,"edits":[null]}`,
      `{"applyAll":false,"edits":[{"platform":"TWITCH","title":"Live"}]}`,
      `{"applyAll":false,"edits":[{"platform":"Twitch","title":"Live"}]}`,
      `{"applyAll":false,"edits":[{"platform":{"x":1},"title":"Live"}]}`,
      `{"applyAll":false,"edits":[{"platform":42,"title":"Live"}]}`,
      `{"applyAll":false,"edits":[{"platform":["twitch"],"title":"Live"}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":42}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":{"x":1}}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":["Live"]}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":null}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","gameId":42}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","gameId":{"x":1}}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":"fun"}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":42}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":[42]}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":[{"x":1}]}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":[["fun"]]}]}`,
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":[""]}]}`,
    ];
    for (const raw of cases) expectNotOk("stream_update", raw);
    expectRefused("stream_update", `{"applyAll":false,"edits":[["twitch"]]}`);
    expectRefused("stream_update", `{"applyAll":false,"edits":[42]}`);
    expectRefused("stream_update", `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":"fun"}]}`);
    expectRefused("stream_update", `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":[42]}]}`);
  });
});

describe("oversized values", () => {
  it("refuses chat text over 500 characters", () => {
    expectNotOk("chat_send", `{"text":${JSON.stringify("a".repeat(501))},"platforms":["twitch"]}`);
  });

  it("refuses ids over 80 characters and message ids over 200", () => {
    const longId = JSON.stringify("a".repeat(81));
    for (const [tool, field] of Object.entries(ID_FIELD)) {
      // messageId fields carry a 200-character bound, covered separately below.
      if (field !== "messageId") expectRefused(tool, `{"${field}":${longId}}`);
    }
    const longMessageId = JSON.stringify("a".repeat(201));
    for (const tool of ["moderate_delete", "moderate_ban", "moderate_unban"]) {
      expectNotOk(tool, `{"messageId":${longMessageId}}`);
    }
    expectNotOk("moderate_timeout", `{"messageId":${longMessageId},"seconds":600}`);
  });

  it("refuses more than three stream edits, more than ten tags, and a game id over 64 characters", () => {
    expectNotOk(
      "stream_update",
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"A"},{"platform":"youtube","title":"B"},{"platform":"kick","title":"C"},{"platform":"twitch","title":"D"}]}`,
    );
    expectRefused(
      "stream_update",
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","tags":["a","b","c","d","e","f","g","h","i","j","k"]}]}`,
    );
    expectRefused(
      "stream_update",
      `{"applyAll":false,"edits":[{"platform":"twitch","title":"Live","gameId":${JSON.stringify("g".repeat(65))}}]}`,
    );
  });
});
