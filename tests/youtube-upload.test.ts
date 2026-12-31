import { describe, expect, it } from "vitest";
import { YOUTUBE_OAUTH_SCOPE, YOUTUBE_UPLOAD_SCOPE, youtubeScopesCanQuery, youtubeScopesCanUpload } from "../src/shared/platform/youtube-scope";
import { YOUTUBE_MEMBERS_SCOPE, youtubeAuthScopes, youtubeMembersAuthScopes, youtubeUploadAuthScopes } from "../src/shared/optional-counts";
import {
  parseRangeEnd,
  YOUTUBE_UPLOAD_CHUNK_BYTES,
  YOUTUBE_UPLOAD_MAX_STALLS,
  YoutubeUploadClient,
  type YoutubeUploadSource,
} from "../src/shared/platform/youtube-upload";
import { YOUTUBE_QUOTA_COSTS, sharedQuotaMeter } from "../src/shared/platform/youtube-quota";

describe("youtube upload scope helpers", () => {
  it("can-upload requires the recorded upload scope, while can-query keeps its leniency", () => {
    // Empty list is an older login that recorded no scopes: query still
    // attempts, but upload refuses — the upload scope exists only after the
    // explicit allow-uploads action (#433).
    expect(youtubeScopesCanUpload([])).toBe(false);
    expect(youtubeScopesCanUpload([YOUTUBE_OAUTH_SCOPE])).toBe(false);
    expect(youtubeScopesCanUpload([YOUTUBE_UPLOAD_SCOPE])).toBe(true);
    expect(youtubeScopesCanUpload([YOUTUBE_OAUTH_SCOPE, YOUTUBE_UPLOAD_SCOPE])).toBe(true);
    expect(youtubeScopesCanUpload(["openid"])).toBe(false);
    // The query helper is unchanged: an empty list is still attempted.
    expect(youtubeScopesCanQuery([])).toBe(true);
    expect(youtubeScopesCanQuery([YOUTUBE_OAUTH_SCOPE])).toBe(true);
  });

  it("upload auth scopes request force-ssl + upload, and keep members when saved", () => {
    expect(youtubeUploadAuthScopes([])).toBe(`${YOUTUBE_OAUTH_SCOPE} ${YOUTUBE_UPLOAD_SCOPE}`);
    expect(youtubeUploadAuthScopes([YOUTUBE_OAUTH_SCOPE])).toBe(`${YOUTUBE_OAUTH_SCOPE} ${YOUTUBE_UPLOAD_SCOPE}`);
    const withMembers = youtubeUploadAuthScopes([YOUTUBE_MEMBERS_SCOPE]);
    expect(withMembers).toContain(YOUTUBE_OAUTH_SCOPE);
    expect(withMembers).toContain(YOUTUBE_UPLOAD_SCOPE);
    expect(withMembers).toContain(YOUTUBE_MEMBERS_SCOPE);
  });

  it("keeps the existing members auth scopes byte-identical", () => {
    expect(youtubeAuthScopes(false)).toBe(YOUTUBE_OAUTH_SCOPE);
    expect(youtubeAuthScopes(true)).toBe(`${YOUTUBE_OAUTH_SCOPE} ${YOUTUBE_MEMBERS_SCOPE}`);
  });

  it("members auth scopes keep a granted upload scope", () => {
    expect(youtubeMembersAuthScopes([])).toBe(`${YOUTUBE_OAUTH_SCOPE} ${YOUTUBE_MEMBERS_SCOPE}`);
    const withUpload = youtubeMembersAuthScopes([YOUTUBE_UPLOAD_SCOPE]);
    expect(withUpload).toContain(YOUTUBE_OAUTH_SCOPE);
    expect(withUpload).toContain(YOUTUBE_MEMBERS_SCOPE);
    expect(withUpload).toContain(YOUTUBE_UPLOAD_SCOPE);
  });

  it("parses a resume Range header to the next byte", () => {
    expect(parseRangeEnd("bytes=0-8388607")).toBe(8388608);
    expect(parseRangeEnd("bytes 0-99")).toBe(100);
    expect(parseRangeEnd(null)).toBe(0);
    expect(parseRangeEnd("bytes=0-")).toBe(0);
  });

  it("uses an 8 MiB chunk that is a multiple of 256 KiB", () => {
    expect(YOUTUBE_UPLOAD_CHUNK_BYTES).toBe(8 * 1024 * 1024);
    expect(YOUTUBE_UPLOAD_CHUNK_BYTES % (256 * 1024)).toBe(0);
  });
});

describe("youtube upload client", () => {
  it("initiates, sends one chunk, and returns the video id, charging 1600 units", async () => {
    const meter = sharedQuotaMeter();
    meter.usedUnits = 0;
    const calls: { url: string; method: string; body?: unknown }[] = [];
    const fetchImpl = fakeFetch(async (url, init) => {
      calls.push({ url, method: init?.method ?? "GET", body: bodyText(init) });
      if (init?.method === "POST") {
        return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      }
      return new Response(JSON.stringify({ id: "video-1" }), { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl, meter });
    const result = await client.uploadVideo({
      metadata: { title: "Title", description: "Desc", tags: ["a"], categoryId: "20" },
      source: fixedSource(100),
    });
    expect(result).toEqual({ ok: true, videoId: "video-1" });
    expect(meter.usedUnits).toBe(YOUTUBE_QUOTA_COSTS.videosInsert);
    const post = calls.find((call) => call.method === "POST");
    expect(post?.url).toContain("uploadType=resumable");
    expect(post?.url).toContain("part=snippet%2Cstatus");
    expect(post?.body).toContain('"privacyStatus":"public"');
    expect(post?.body).toContain('"categoryId":"20"');
  });

  it("resumes from a 308 with a Range query", async () => {
    const meter = sharedQuotaMeter();
    meter.usedUnits = 0;
    const total = YOUTUBE_UPLOAD_CHUNK_BYTES + 100;
    const calls: { method: string; range?: string }[] = [];
    const fetchImpl = fakeFetch(async (_url, init) => {
      const method = init?.method ?? "GET";
      const range = new Headers(init?.headers).get("content-range") ?? undefined;
      calls.push({ method, range });
      if (method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      if (range?.startsWith("bytes */")) return new Response("", { status: 308, headers: { Range: `bytes=0-${YOUTUBE_UPLOAD_CHUNK_BYTES - 1}` } });
      if (range === `bytes ${YOUTUBE_UPLOAD_CHUNK_BYTES}-${total - 1}/${total}`) {
        return new Response(JSON.stringify({ id: "video-2" }), { status: 200 });
      }
      return new Response("", { status: 308 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl, meter });
    const result = await client.uploadVideo({
      metadata: { title: "Title", description: "", tags: [], categoryId: "20" },
      source: fixedSource(total),
    });
    expect(result).toEqual({ ok: true, videoId: "video-2" });
    expect(calls.some((call) => call.range?.startsWith("bytes */"))).toBe(true);
  });

  it("resumes from a provided session without re-initiating", async () => {
    let posted = false;
    const fetchImpl = fakeFetch(async (_url, init) => {
      if (init?.method === "POST") posted = true;
      return new Response(JSON.stringify({ id: "video-3" }), { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(10),
      session: { sessionUri: "https://upload.example/session", totalBytes: 10 },
    });
    expect(result).toEqual({ ok: true, videoId: "video-3" });
    expect(posted).toBe(false);
  });

  it("maps a 404 or 410 from the session to session-expired", async () => {
    for (const status of [404, 410]) {
      const fetchImpl = fakeFetch(async (_url, init) => {
        if (init?.method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
        return new Response("gone", { status });
      });
      const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
      const result = await client.uploadVideo({
        metadata: { title: "T", description: "", tags: [], categoryId: "20" },
        source: fixedSource(10),
      });
      expect(result).toMatchObject({ ok: false, kind: "session-expired" });
    }
  });

  it("does not reset the resume offset when the status query returns 500 (#828)", async () => {
    const total = 100;
    const ranges: string[] = [];
    const fetchImpl = fakeFetch(async (_url, init) => {
      const range = new Headers(init?.headers).get("content-range") ?? "";
      ranges.push(range);
      if (range.startsWith("bytes */")) return new Response("server error", { status: 500 });
      return new Response(JSON.stringify({ id: "video-828" }), { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(total),
      session: { sessionUri: "https://upload.example/session", totalBytes: total },
    });
    // A 500 is an attempt failure, not "0 bytes confirmed". No chunk may be
    // resent from byte 0 after it.
    expect(result).toMatchObject({ ok: false, kind: "error" });
    expect(result.ok === false && result.message).toMatch(/HTTP 500/);
    expect(ranges.some((range) => range.startsWith("bytes ") && !range.startsWith("bytes */"))).toBe(false);
  });

  it("still restarts the session for 404/410 from the status query (#828)", async () => {
    for (const status of [404, 410]) {
      const fetchImpl = fakeFetch(async (_url, init) => {
        const range = new Headers(init?.headers).get("content-range") ?? "";
        if (range.startsWith("bytes */")) return new Response("gone", { status });
        return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      });
      const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
      const result = await client.uploadVideo({
        metadata: { title: "T", description: "", tags: [], categoryId: "20" },
        source: fixedSource(10),
        session: { sessionUri: "https://upload.example/session", totalBytes: 10 },
      });
      expect(result).toMatchObject({ ok: false, kind: "session-expired" });
    }
  });

  it("resumes from status-confirmed bytes when a chunk PUT throws (#830)", async () => {
    const total = 100;
    const confirmed = 40;
    const ranges: string[] = [];
    let chunks = 0;
    const fetchImpl = fakeFetch(async (_url, init) => {
      if (init?.method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      const range = new Headers(init?.headers).get("content-range") ?? "";
      ranges.push(range);
      if (range.startsWith("bytes */")) {
        return new Response("", { status: 308, headers: { Range: `bytes=0-${confirmed - 1}` } });
      }
      chunks += 1;
      if (chunks === 1) throw new Error("chunk timeout");
      return new Response(JSON.stringify({ id: "video-830" }), { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(total),
    });
    expect(result).toEqual({ ok: true, videoId: "video-830" });
    const chunkRanges = ranges.filter((range) => range.startsWith("bytes ") && !range.startsWith("bytes */"));
    // First chunk threw; the resumed send starts where the server confirmed,
    // never again at byte 0.
    expect(chunkRanges[0]).toContain("bytes 0-");
    expect(chunkRanges[1]).toContain(`bytes ${confirmed}-`);
  });

  it("aborts within the no-progress budget when a failing chunk never advances (#830)", async () => {
    let chunks = 0;
    let statuses = 0;
    const fetchImpl = fakeFetch(async (_url, init) => {
      if (init?.method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      const range = new Headers(init?.headers).get("content-range") ?? "";
      if (range.startsWith("bytes */")) {
        statuses += 1;
        // 308 with no Range: the server has confirmed nothing.
        return new Response("", { status: 308 });
      }
      chunks += 1;
      throw new Error("chunk timeout");
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(100),
    });
    expect(result).toMatchObject({ ok: false, kind: "error" });
    expect(result.ok === false && result.message).toMatch(/no progress/);
    expect(chunks).toBe(YOUTUBE_UPLOAD_MAX_STALLS);
    expect(statuses).toBe(YOUTUBE_UPLOAD_MAX_STALLS);
  });

  it("treats a network failure during the resume status query as a generic error, not expired", async () => {
    const fetchImpl = fakeFetch(async (_url, init) => {
      if (init?.method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      throw new Error("network down");
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(10),
      session: { sessionUri: "https://upload.example/session", totalBytes: 10 },
    });
    expect(result).toMatchObject({ ok: false, kind: "error" });
  });

  it("resolves a completed upload from a 200 status query to the video id, with no chunk PUT", async () => {
    const methods: string[] = [];
    const fetchImpl = fakeFetch(async (_url, init) => {
      methods.push(init?.method ?? "GET");
      return new Response(JSON.stringify({ id: "video-done" }), { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(10),
      session: { sessionUri: "https://upload.example/session", totalBytes: 10 },
    });
    expect(result).toEqual({ ok: true, videoId: "video-done" });
    expect(methods).toEqual(["PUT"]);
  });

  it("resumes from the server-confirmed bytes reported by the status query", async () => {
    const total = 100;
    const confirmed = 40;
    const ranges: string[] = [];
    const fetchImpl = fakeFetch(async (_url, init) => {
      const range = new Headers(init?.headers).get("content-range") ?? "";
      ranges.push(range);
      if (range.startsWith("bytes */")) {
        return new Response("", { status: 308, headers: { Range: `bytes=0-${confirmed - 1}` } });
      }
      return new Response(JSON.stringify({ id: "video-4" }), { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(total),
      session: { sessionUri: "https://upload.example/session", totalBytes: total },
    });
    expect(result).toEqual({ ok: true, videoId: "video-4" });
    const firstChunk = ranges.find((range) => range.startsWith("bytes ") && !range.includes("*"));
    expect(firstChunk).toContain(`bytes ${confirmed}-`);
  });

  it("treats a completed status query with no readable video id as an error", async () => {
    const fetchImpl = fakeFetch(async () => new Response("{}", { status: 200 }));
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(10),
      session: { sessionUri: "https://upload.example/session", totalBytes: 10 },
    });
    expect(result).toMatchObject({ ok: false, kind: "error" });
  });

  it("treats a completed chunk with no readable video id as an error", async () => {
    const fetchImpl = fakeFetch(async (_url, init) => {
      if (init?.method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      return new Response("{}", { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(10),
    });
    expect(result).toMatchObject({ ok: false, kind: "error" });
  });

  it("reports the video id through onProgress before the result resolves (#774)", async () => {
    const progress: { confirmedBytes: number; totalBytes: number; sessionUri: string; videoId?: string }[] = [];
    let resolved = false;
    const fetchImpl = fakeFetch(async (_url, init) => {
      if (init?.method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      return new Response(JSON.stringify({ id: "video-5" }), { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    const result = await client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: fixedSource(10),
      onProgress: (report) => {
        // The completion report must fire before the promise resolves, so a
        // caller that persists on this callback never misses the id.
        expect(resolved).toBe(false);
        progress.push(report);
      },
    });
    resolved = true;
    expect(result).toEqual({ ok: true, videoId: "video-5" });
    const last = progress[progress.length - 1];
    expect(last?.videoId).toBe("video-5");
    expect(last?.confirmedBytes).toBe(10);
  });

  it("posts thumbnails.set with the video id and image bytes, charging 50 units", async () => {
    const meter = sharedQuotaMeter();
    meter.usedUnits = 0;
    let captured: { url: string; contentType: string | null; body: Uint8Array | null } = { url: "", contentType: null, body: null };
    const fetchImpl = fakeFetch(async (url, init) => {
      captured = {
        url,
        contentType: new Headers(init?.headers).get("content-type"),
        body: init?.body ? new Uint8Array(init.body as ArrayBuffer) : null,
      };
      return new Response("", { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl, meter });
    await client.setThumbnail({ videoId: "video-1", bytes: new Uint8Array([1, 2, 3]), contentType: "image/jpeg" });
    expect(captured.url).toContain("videoId=video-1");
    expect(captured.contentType).toBe("image/jpeg");
    expect(captured.body).toEqual(new Uint8Array([1, 2, 3]));
    expect(meter.usedUnits).toBe(YOUTUBE_QUOTA_COSTS.thumbnailsSet);
  });

  it("posts thumbnails.set to the media-upload host, never the plain data host (#936)", async () => {
    let captured: { url: string; method: string; contentType: string | null; body: Uint8Array | null } = {
      url: "",
      method: "",
      contentType: null,
      body: null,
    };
    const fetchImpl = fakeFetch(async (url, init) => {
      captured = {
        url,
        method: init?.method ?? "GET",
        contentType: new Headers(init?.headers).get("content-type"),
        body: init?.body ? new Uint8Array(init.body as ArrayBuffer) : null,
      };
      return new Response("", { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });
    await client.setThumbnail({ videoId: "video-936", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0x00]), contentType: "image/jpeg" });

    // thumbnails.set takes raw image bytes, which the plain data API host
    // refuses — the request MUST go to the /upload/ media host (#936). The
    // exact URL is the contract, so the videoId rides along as a query param
    // on that one endpoint and nothing else changes.
    expect(captured.url).toBe("https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=video-936");
    expect(captured.method).toBe("POST");
    expect(captured.contentType).toBe("image/jpeg");
    expect(captured.body).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0x00]));
  });

  it("surfaces YouTube's own reason when thumbnails.set is refused (#917)", async () => {
    const fetchImpl = fakeFetch(async () => new Response(JSON.stringify({
      error: {
        message: "The request metadata is invalid.",
        errors: [{ reason: "invalidImage", message: "The image is not a valid JPEG." }],
      },
    }), { status: 400 }));
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl });

    await expect(client.setThumbnail({ videoId: "video-1", bytes: new Uint8Array([1]), contentType: "image/jpeg" }))
      .rejects.toThrow("YouTube refused the thumbnail (HTTP 400): The image is not a valid JPEG.");
  });

  it("reads a video's current snippet before a title-only update, charging 1 unit (#914 follow-up)", async () => {
    const meter = sharedQuotaMeter();
    meter.usedUnits = 0;
    let captured: { url: string; method: string } = { url: "", method: "" };
    const fetchImpl = fakeFetch(async (url, init) => {
      captured = { url, method: init?.method ?? "GET" };
      return new Response(JSON.stringify({
        items: [{
          snippet: {
            title: "The stream's original title",
            description: "Original description with links",
            tags: ["kingdom come", "part 24"],
            categoryId: "20",
          },
        }],
      }), { status: 200 });
    });
    const client = new YoutubeUploadClient({ token: async () => "ya29.token", fetchImpl, meter });

    const metadata = await client.getVideoMetadata({ videoId: "vod-9" });

    expect(captured.method).toBe("GET");
    expect(captured.url).toBe("https://www.googleapis.com/youtube/v3/videos?part=snippet&id=vod-9");
    expect(metadata).toEqual({
      title: "The stream's original title",
      description: "Original description with links",
      tags: ["kingdom come", "part 24"],
      categoryId: "20",
    });
    expect(meter.usedUnits).toBe(YOUTUBE_QUOTA_COSTS.videosList);
  });
});

function fixedSource(totalBytes: number): YoutubeUploadSource {
  return {
    totalBytes,
    contentType: "video/mp4",
    readChunk: async (start, length) => new Uint8Array(Math.min(length, totalBytes - start)),
  };
}

function fakeFetch(handler: (url: string, init?: RequestInit) => Promise<Response>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init)) as typeof fetch;
}

function bodyText(init: RequestInit | undefined): string {
  if (typeof init?.body === "string") return init.body;
  return "";
}
