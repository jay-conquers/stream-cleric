import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { registerHighlightsIpc } from "../src/main/ipc/highlights";
import type { WindowIpc } from "../src/main/ipc/types";
import { fetchModelList } from "../src/main/highlights/models";
import { askHighlightsConnections } from "../src/main/highlights/connections";
import { HighlightsService } from "../src/main/highlights/service";
import { HIGHLIGHTS_MODELS_TIMEOUT_MS, modelIdsFrom, modelsListUrl } from "../src/shared/highlights-models";
import { defaultHighlights } from "../src/shared/highlights";
import { bodyOf, fetchRouter, json } from "./helpers/fetch-router";

/**
 * #456 — the Model field offers the provider's own model IDs. The main
 * process makes one GET to the OpenAI-compatible models list with the saved
 * key and hands the window model ID strings, nothing else.
 */

const FAKE_KEY = "fake-key-for-tests-0000";
const META_ENDPOINT = "https://api.meta.example/v1/chat/completions";
const OTHER_ENDPOINT = "http://localhost:11434/v1/chat/completions";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-models-"));
  dirs.push(dir);
  return dir;
}

/** Ask files with a keyed Meta profile, a keyed local one, and one with no saved key. */
function askDir(): string {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "ask.json"), JSON.stringify({
    v: 2,
    profiles: [
      { id: "meta", command: "ask", answerer: "builtin", enabled: true, model: "muse-ember-1.1", preset: "custom", baseUrl: META_ENDPOINT },
      { id: "local", command: "local", answerer: "builtin", enabled: true, model: "llama3", preset: "custom", baseUrl: OTHER_ENDPOINT },
      { id: "nokey", command: "nokey", answerer: "builtin", enabled: true, model: "m", preset: "custom", baseUrl: "https://nokey.test/v1/chat/completions" },
    ],
  }));
  fs.writeFileSync(path.join(dir, "ask-keys.json"), JSON.stringify({ v: 1, keys: { meta: FAKE_KEY, local: "local-key-for-tests-00" } }));
  return dir;
}

function service(dir: string, fetchImpl: typeof fetch): HighlightsService {
  return new HighlightsService({
    configDir: dir,
    settings: () => defaultHighlights(),
    connections: askHighlightsConnections(() => dir),
    fetchImpl,
  });
}

describe("where a provider lists its models", () => {
  it("is the base of the chat-completions URL with models as the last segment", () => {
    expect(modelsListUrl(META_ENDPOINT)).toBe("https://api.meta.example/v1/models");
    expect(modelsListUrl("https://api.x.ai/v1/chat/completions")).toBe("https://api.x.ai/v1/models");
    // A custom endpoint Ask posts to as it is, whatever its last segment.
    expect(modelsListUrl("http://localhost:11434/v1/ask")).toBe("http://localhost:11434/v1/models");
    expect(modelsListUrl("http://localhost:11434/v1/chat/completions/")).toBe("http://localhost:11434/v1/models");
    expect(modelsListUrl("https://host.example")).toBe("https://host.example/models");
  });

  it("keeps what the endpoint needs beside the path", () => {
    expect(modelsListUrl("https://azure.example/openai/deployments/x/chat/completions?api-version=2024-06-01")).toBe(
      "https://azure.example/openai/deployments/x/models?api-version=2024-06-01",
    );
  });

  it("is nothing when there is no URL to build it from", () => {
    expect(modelsListUrl("")).toBe("");
    expect(modelsListUrl("not a url")).toBe("");
  });
});

describe("the model IDs in a models reply", () => {
  it("are the ids of an OpenAI-style list, trimmed, in order, each once", () => {
    expect(modelIdsFrom({ object: "list", data: [{ id: "muse-ember-1.1", object: "model" }, { id: " maven " }, { id: "" }, { object: "model" }, { id: "muse-ember-1.1" }] }))
      .toEqual(["muse-ember-1.1", "maven"]);
    expect(modelIdsFrom([{ id: "b" }, { id: "a" }])).toEqual(["b", "a"]);
  });

  it("are nothing when the reply is not that list", () => {
    expect(modelIdsFrom({ data: { id: "x" } })).toEqual([]);
    expect(modelIdsFrom({ models: [{ name: "llama3" }] })).toEqual([]);
    expect(modelIdsFrom({ error: { message: "nope" } })).toEqual([]);
    expect(modelIdsFrom("muse-ember-1.1")).toEqual([]);
    expect(modelIdsFrom(null)).toEqual([]);
  });
});

describe("one models request", () => {
  it("GETs the list with the saved key as a header and returns model ID strings only", async () => {
    const { fetchImpl, calls } = fetchRouter((request) =>
      request.where === "api.meta.example/v1/models" ? json({ object: "list", data: [{ id: "muse-ember-1.1" }, { id: "muse-ember-1.1-pro" }] }) : undefined,
    );
    const ids = await fetchModelList({ chatCompletionsUrl: META_ENDPOINT, apiKey: FAKE_KEY, timeoutMs: 1_000, fetchImpl });
    expect(ids).toEqual(["muse-ember-1.1", "muse-ember-1.1-pro"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toBe("https://api.meta.example/v1/models");
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(bodyOf(calls[0])).toBeUndefined();
  });

  it("is an empty list on a non-200 answer", async () => {
    const { fetchImpl } = fetchRouter(() => json({ error: { message: `bad key ${FAKE_KEY}` } }, 401));
    expect(await fetchModelList({ chatCompletionsUrl: META_ENDPOINT, apiKey: FAKE_KEY, timeoutMs: 1_000, fetchImpl })).toEqual([]);
  });

  it("is an empty list when the answer is not the list, or cannot be read", async () => {
    const odd = fetchRouter(() => json({ error: "not a list" }));
    expect(await fetchModelList({ chatCompletionsUrl: META_ENDPOINT, apiKey: FAKE_KEY, timeoutMs: 1_000, fetchImpl: odd.fetchImpl })).toEqual([]);
    const unreadable = fetchRouter(() => new Response("<html>gateway</html>", { status: 200 }));
    expect(await fetchModelList({ chatCompletionsUrl: META_ENDPOINT, apiKey: FAKE_KEY, timeoutMs: 1_000, fetchImpl: unreadable.fetchImpl })).toEqual([]);
  });

  it("is an empty list when the provider does not answer in time", async () => {
    let aborted = false;
    const hanging: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(new Error("aborted"));
      }, { once: true });
    });
    expect(await fetchModelList({ chatCompletionsUrl: META_ENDPOINT, apiKey: FAKE_KEY, timeoutMs: 20, fetchImpl: hanging })).toEqual([]);
    expect(aborted).toBe(true);
  });

  it("is an empty list when the request itself fails", async () => {
    const offline: typeof fetch = async () => {
      throw new Error("offline");
    };
    expect(await fetchModelList({ chatCompletionsUrl: META_ENDPOINT, apiKey: FAKE_KEY, timeoutMs: 1_000, fetchImpl: offline })).toEqual([]);
  });

  it("makes no request without a URL to ask, or without a key to send", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({ data: [{ id: "never" }] }));
    expect(await fetchModelList({ chatCompletionsUrl: "", apiKey: FAKE_KEY, timeoutMs: 1_000, fetchImpl })).toEqual([]);
    expect(await fetchModelList({ chatCompletionsUrl: META_ENDPOINT, apiKey: " ", timeoutMs: 1_000, fetchImpl })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("waits no longer than the models timeout", () => {
    expect(HIGHLIGHTS_MODELS_TIMEOUT_MS).toBeLessThan(30_000);
  });
});

describe("the model IDs a Highlights service offers", () => {
  it("lists the default connection's models for an empty id and a named connection's for its id, with its own key", async () => {
    const dir = askDir();
    const { fetchImpl, calls } = fetchRouter((request) => {
      if (request.where === "api.meta.example/v1/models") return json({ data: [{ id: "muse-ember-1.1" }, { id: "muse-ember-1.1-pro" }] });
      if (request.where === "localhost:11434/v1/models") return json({ data: [{ id: "llama3" }] });
      return undefined;
    });
    const highlights = service(dir, fetchImpl);

    expect(await highlights.listModels("")).toEqual(["muse-ember-1.1", "muse-ember-1.1-pro"]);
    expect(await highlights.listModels("local")).toEqual(["llama3"]);
    expect(calls.map((call) => [call.url, call.headers.authorization])).toEqual([
      ["https://api.meta.example/v1/models", `Bearer ${FAKE_KEY}`],
      ["http://localhost:11434/v1/models", "Bearer local-key-for-tests-00"],
    ]);
  });

  it("asks nothing of a connection with no saved key, and of no connection at all", async () => {
    const dir = askDir();
    const { fetchImpl, calls } = fetchRouter(() => json({ data: [{ id: "m" }] }));

    expect(await service(dir, fetchImpl).listModels("nokey")).toEqual([]);
    const empty = tempDir();
    fs.writeFileSync(path.join(empty, "ask.json"), JSON.stringify({ v: 2, profiles: [] }));
    expect(await service(empty, fetchImpl).listModels("")).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("keeps a connection's list for the session, however its id is asked for", async () => {
    const dir = askDir();
    const { fetchImpl, calls } = fetchRouter((request) =>
      request.where === "api.meta.example/v1/models" ? json({ data: [{ id: "muse-ember-1.1" }] }) : undefined,
    );
    const highlights = service(dir, fetchImpl);

    await highlights.listModels("");
    await highlights.listModels("meta");
    // A stale id follows the shared default, as every other call on a connection does.
    await highlights.listModels("removed-profile");
    expect(calls).toHaveLength(1);
  });

  it("asks again after a failed list, so one bad answer does not leave the field empty for the session", async () => {
    const dir = askDir();
    let answers = 0;
    const { fetchImpl, calls } = fetchRouter(() => {
      answers += 1;
      return answers === 1 ? json({ error: "busy" }, 503) : json({ data: [{ id: "muse-ember-1.1" }] });
    });
    const highlights = service(dir, fetchImpl);

    expect(await highlights.listModels("meta")).toEqual([]);
    expect(await highlights.listModels("meta")).toEqual(["muse-ember-1.1"]);
    expect(calls).toHaveLength(2);
  });

  it("asks again in a new session", async () => {
    const dir = askDir();
    const { fetchImpl, calls } = fetchRouter(() => json({ data: [{ id: "muse-ember-1.1" }] }));

    await service(dir, fetchImpl).listModels("meta");
    await service(dir, fetchImpl).listModels("meta");
    expect(calls).toHaveLength(2);
  });

  it("never throws, and never returns the key or the endpoint", async () => {
    const dir = askDir();
    const { fetchImpl } = fetchRouter(() => new Response(`key ${FAKE_KEY} at ${META_ENDPOINT}`, { status: 500 }));

    const ids = await service(dir, fetchImpl).listModels("meta");
    expect(ids).toEqual([]);
    expect(JSON.stringify(ids)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(ids)).not.toContain("api.meta.example");
  });
});

describe("the app:highlights-models channel", () => {
  function register(highlights: HighlightsService) {
    const configDir = tempDir();
    const handlers = new Map<string, Handler>();
    registerHighlightsIpc({
      ipc: {
        handle: (channel: string, fn: Handler) => handlers.set(channel, fn),
        on: () => undefined,
      },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      shell: {},
      runtime: {
        settings: { file: path.join(configDir, "settings.json"), load: () => ({ highlights: defaultHighlights() }) },
        log: { warn: () => undefined },
        highlights: () => highlights,
      },
      requireUpdates: () => {
        throw new Error("no updates in this harness");
      },
    } as unknown as WindowIpc);
    const handler = (channel: string): Handler => {
      const found = handlers.get(channel);
      if (!found) throw new Error(`handler missing: ${channel}`);
      return found;
    };
    return handler;
  }

  it("answers with the connection's model IDs, and with an empty list for anything that is not an id", async () => {
    const dir = askDir();
    const { fetchImpl } = fetchRouter((request) =>
      request.where === "localhost:11434/v1/models" ? json({ data: [{ id: "llama3" }, { id: "llama3.1" }] }) : undefined,
    );
    const handler = register(service(dir, fetchImpl));

    expect(await handler("app:highlights-models")({}, "local")).toEqual(["llama3", "llama3.1"]);
    expect(await handler("app:highlights-models")({}, undefined)).toEqual([]);
    expect(await handler("app:highlights-models")({}, { id: "local" })).toEqual([]);
  });
});
