import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { CantripApiError, CantripClient } from "../src/main/cantrip/client";
import { hostedJobsEntitled, type CantripSubscription } from "../src/shared/cantrip";
import type { WireManifest } from "../src/shared/highlights-wire";
import { bodyOf, fetchRouter, json } from "./helpers/fetch-router";
import { tempDir } from "./helpers/tmp";

const BASE = "https://api.cantriplabs.com";
const MANIFEST: WireManifest = {
  sources: [
    { key: "s1", source: { kind: "file", fingerprint: { sizeBytes: 12_345, probeHash: "abc123", durationSec: 42.5 }, keptClaim: false } },
  ],
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function clientFor(fetchImpl: typeof fetch): CantripClient {
  return new CantripClient({ baseUrl: BASE, fetchImpl, accessToken: async () => "access-1" });
}

describe("cantrip job client", () => {
  it("posts /jobs/preflight with the wire manifest itself as the body", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({
      quoteId: "quote-1",
      countsNeeded: 2,
      sources: [{ key: "s1", freshOrKept: "fresh", mediaSeconds: 42.5 }],
      expiresAt: "2026-12-30T12:10:00.000Z",
    }));
    const quote = await clientFor(fetchImpl).preflight(MANIFEST);
    expect(quote).toEqual({
      quoteId: "quote-1",
      countsNeeded: 2,
      sources: [{ key: "s1", freshOrKept: "fresh", mediaSeconds: 42.5 }],
      expiresAt: "2026-12-30T12:10:00.000Z",
    });
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.where).toBe("api.cantriplabs.com/jobs/preflight");
    expect(calls[0]?.headers.authorization).toBe("Bearer access-1");
    expect(bodyOf(calls[0])).toEqual(MANIFEST);
    // The wire manifest is the whole body: no wrapper, no path, no credential.
    expect(Object.keys(bodyOf(calls[0]) as Record<string, unknown>)).toEqual(["sources"]);
  });

  it("submits { quoteId, clientReference } and reads the job view", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({
      id: "job-1",
      status: "awaiting_media",
      sources: [{ key: "s1", state: "awaiting_media", counts: { jobs: 1 }, chargedCounts: null }],
      countsCharged: 0,
      releasedCounts: 0,
      resultPrefix: null,
      materialExpiresAt: null,
      reportLines: [],
    }));
    const job = await clientFor(fetchImpl).submitJob({ quoteId: "quote-1", clientReference: "run-1" });
    expect(job.id).toBe("job-1");
    expect(job.sources[0]?.counts).toEqual({ jobs: 1 });
    expect(calls[0]?.where).toBe("api.cantriplabs.com/jobs");
    expect(bodyOf(calls[0])).toEqual({ quoteId: "quote-1", clientReference: "run-1" });
  });

  it("requests uploads with an empty body and reads one presigned PUT per source", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json([
      { key: "s1", uploadUrl: "https://objects.example/put/s1?signature=1", objectKey: "objects/s1" },
    ]));
    const targets = await clientFor(fetchImpl).requestUploads("job-1");
    expect(targets).toEqual([{ key: "s1", uploadUrl: "https://objects.example/put/s1?signature=1", objectKey: "objects/s1" }]);
    expect(calls[0]?.where).toBe("api.cantriplabs.com/jobs/job-1/uploads");
    expect(bodyOf(calls[0])).toEqual({});
  });

  it("completes one object per request and accepts an empty answer", async () => {
    const { fetchImpl, calls } = fetchRouter(() => new Response(null, { status: 204 }));
    await clientFor(fetchImpl).completeUpload("job-1", "s1");
    expect(calls[0]?.where).toBe("api.cantriplabs.com/jobs/job-1/uploads/complete");
    expect(bodyOf(calls[0])).toEqual({ sourceKey: "s1" });
  });

  it("reads /jobs/:id and /jobs/:id/candidates", async () => {
    const { fetchImpl, calls } = fetchRouter((request) => {
      if (request.where.endsWith("/candidates")) {
        return json({ jobId: "job-1", sources: [{ key: "s1", downloadUrl: "https://objects.example/get/envelope.json", expiresAt: "2026-12-30T13:00:00.000Z" }] });
      }
      return json({ id: "job-1", status: "transcribing", sources: [], countsCharged: 0, releasedCounts: 0, resultPrefix: null, materialExpiresAt: null, reportLines: [] });
    });
    const client = clientFor(fetchImpl);
    expect((await client.getJob("job-1")).status).toBe("transcribing");
    expect(await client.getCandidates("job-1")).toEqual({
      jobId: "job-1",
      sources: [{ key: "s1", downloadUrl: "https://objects.example/get/envelope.json", expiresAt: "2026-12-30T13:00:00.000Z" }],
    });
    expect(calls.map((call) => call.where)).toEqual([
      "api.cantriplabs.com/jobs/job-1",
      "api.cantriplabs.com/jobs/job-1/candidates",
    ]);
  });

  it("posts picks in the exact body and reads the job view", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({ id: "job-1", status: "rendering", sources: [], countsCharged: 0, releasedCounts: 0, resultPrefix: null, materialExpiresAt: null, reportLines: [] }));
    const job = await clientFor(fetchImpl).submitPicks("job-1", [
      { sourceKey: "s1", startSec: 1.5, endSec: 4 },
      { sourceKey: "s2", startSec: 9, endSec: 12 },
    ]);
    expect(job.status).toBe("rendering");
    expect(calls[0]?.where).toBe("api.cantriplabs.com/jobs/job-1/picks");
    expect(calls[0]?.headers.authorization).toBe("Bearer access-1");
    expect(bodyOf(calls[0])).toEqual({ picks: [{ sourceKey: "s1", startSec: 1.5, endSec: 4 }, { sourceKey: "s2", startSec: 9, endSec: 12 }] });
  });

  it("reads cancel with charged sources and released counts", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({
      job: { id: "job-1", status: "cancelled", sources: [{ key: "s1", state: "cancelled", counts: null, chargedCounts: { render: 1 } }], countsCharged: 1, releasedCounts: 2, resultPrefix: null, materialExpiresAt: null, reportLines: [] },
      chargedSources: [{ sourceKey: "s1", counts: { render: 1 } }],
      releasedCounts: 2,
    }));
    const result = await clientFor(fetchImpl).cancelJob("job-1");
    expect(result.job.status).toBe("cancelled");
    expect(result.chargedSources).toEqual([{ sourceKey: "s1", counts: { render: 1 } }]);
    expect(result.releasedCounts).toBe(2);
    expect(calls[0]?.where).toBe("api.cantriplabs.com/jobs/job-1/cancel");
    expect(bodyOf(calls[0])).toEqual({});
  });

  it("reads the result record, including gap lines and absent download URLs", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({
      jobId: "job-1",
      status: "completed",
      resultPrefix: "results/job-1/",
      releasedCounts: 1,
      sources: [
        { sourceKey: "s1", outcome: "rendered", counts: { render: 1 }, resultRef: "results/s1.mp4", downloadUrl: "https://objects.example/seg/s1" },
        { sourceKey: "s2", outcome: "refunded", counts: null, resultRef: null },
      ],
      gaps: ["s2"],
    }));
    const result = await clientFor(fetchImpl).getResult("job-1");
    expect(result.sources[0]).toEqual({ sourceKey: "s1", outcome: "rendered", counts: { render: 1 }, resultRef: "results/s1.mp4", downloadUrl: "https://objects.example/seg/s1" });
    expect(result.sources[1]?.downloadUrl).toBeNull();
    expect(result.gaps).toEqual(["s2"]);
    expect(calls[0]?.where).toBe("api.cantriplabs.com/jobs/job-1/result");
  });

  it("carries the server's refusal code and extras verbatim", async () => {
    const { fetchImpl } = fetchRouter(() => json({ error: "insufficient_counts", shortfall: { jobs: 2 }, message: "Need 2 more." }, 402));
    const error = await clientFor(fetchImpl)
      .submitJob({ quoteId: "quote-1", clientReference: "run-1" })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CantripApiError);
    const api = error as CantripApiError;
    expect(api.status).toBe(402);
    expect(api.code).toBe("insufficient_counts");
    expect(api.route).toBe("/jobs");
    expect(api.extras).toEqual({ shortfall: { jobs: 2 }, message: "Need 2 more." });
  });

  it("lets a denylist refusal ride the same error shape", async () => {
    const { fetchImpl } = fetchRouter(() => json({ error: "source_denied", sourceKey: "s1", reason: "blocked material" }, 422));
    const error = await clientFor(fetchImpl).preflight(MANIFEST).catch((err: unknown) => err);
    expect(error).toMatchObject({ status: 422, code: "source_denied", extras: { sourceKey: "s1", reason: "blocked material" } });
  });
});

describe("cantrip presigned transfer", () => {
  it("PUTs a file with no Authorization header and no Cantrip base URL", async () => {
    const dir = tempDir("cleric-cantrip-upload-");
    dirs.push(dir);
    const file = `${dir}/bundle.mp4`;
    fs.writeFileSync(file, Buffer.from("bundle-bytes"));
    const { fetchImpl, calls } = fetchRouter(() => new Response(null, { status: 200 }));
    await clientFor(fetchImpl).uploadFile("https://objects.example/put/s1?signature=1", file, 12);
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.url).toBe("https://objects.example/put/s1?signature=1");
    expect(calls[0]?.headers.authorization).toBeUndefined();
    expect(calls[0]?.headers["content-type"]).toBe("application/octet-stream");
    expect(calls[0]?.body).toBe("bundle-bytes");
  });

  it("GETs a presigned envelope with no Authorization header", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({ protocol: 1, unitId: "u", jobId: "job-1", sourceKey: "s1", stage: "transcribe", transcript: { segments: [] }, scan: { peaks: [], silence: [], scenes: [] }, candidates: { candidates: [], quiet: true } }));
    const envelope = await clientFor(fetchImpl).downloadJson<{ protocol: number }>("https://objects.example/get/envelope.json?signature=1");
    expect(envelope.protocol).toBe(1);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toBe("https://objects.example/get/envelope.json?signature=1");
    expect(calls[0]?.headers.authorization).toBeUndefined();
    expect(new URL(calls[0]!.url).origin).not.toBe(new URL(BASE).origin);
  });

  it("GETs a presigned segment to disk with no Authorization header", async () => {
    const dir = tempDir("cleric-cantrip-download-");
    dirs.push(dir);
    const file = `${dir}/segment.mp4`;
    const { fetchImpl, calls } = fetchRouter(() => new Response(Buffer.from("segment-bytes"), { status: 200 }));
    await clientFor(fetchImpl).downloadFile("https://objects.example/seg/s1?signature=1", file);
    expect(fs.readFileSync(file, "utf8")).toBe("segment-bytes");
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toBe("https://objects.example/seg/s1?signature=1");
    expect(calls[0]?.headers.authorization).toBeUndefined();
  });

  it("refuses to upload bytes that no longer match the fingerprint size", async () => {
    const dir = tempDir("cleric-cantrip-upload-");
    dirs.push(dir);
    const file = `${dir}/bundle.mp4`;
    fs.writeFileSync(file, Buffer.from("short"));
    const { fetchImpl, calls } = fetchRouter(() => new Response(null, { status: 200 }));
    await expect(clientFor(fetchImpl).uploadFile("https://objects.example/put/s1", file, 99)).rejects.toThrow(/changed after its fingerprint/);
    expect(calls).toHaveLength(0);
  });
});

describe("cantrip hosted entitlement", () => {
  function subscription(tier: string | null, status: string | null, counts: Record<string, number> | null): CantripSubscription {
    return { tier, status, counts };
  }

  it("is true for Max in a billable-good status, without needing an included count", () => {
    expect(hostedJobsEntitled(subscription("max", "active", null))).toBe(true);
    expect(hostedJobsEntitled(subscription("max", "trialing", { includedGranted: 0 }))).toBe(true);
    expect(hostedJobsEntitled(subscription("max", "past_due", null))).toBe(true);
  });

  it("is true for a lower tier only when the ledger granted included counts", () => {
    expect(hostedJobsEntitled(subscription("basic", "active", { includedGranted: 5 }))).toBe(true);
    expect(hostedJobsEntitled(subscription("basic", "active", { includedGranted: 0 }))).toBe(false);
    expect(hostedJobsEntitled(subscription("basic", "active", { jobsRemaining: 5 }))).toBe(false);
    expect(hostedJobsEntitled(subscription("basic", "active", null))).toBe(false);
  });

  it("is false outside trialing, active, and past_due", () => {
    for (const status of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused", null]) {
      expect(hostedJobsEntitled(subscription("max", status, { includedGranted: 10 }))).toBe(false);
    }
    expect(hostedJobsEntitled(null)).toBe(false);
  });

  it("ignores case and whitespace in the names the server sends", () => {
    expect(hostedJobsEntitled(subscription(" Max ", " ACTIVE ", null))).toBe(true);
    expect(hostedJobsEntitled(subscription("basic", "Past_Due", { includedGranted: 1 }))).toBe(true);
  });
});
