import { describe, expect, it } from "vitest";
import { FFMPEG_SHA256, checksumMatches, ffmpegReleaseAsset, ffmpegUnsupportedReason, hashMatches, sha256Hex } from "../src/shared/ffmpeg-release";

describe("ffmpeg release", () => {
  it("records a well-formed sha256 digest for every pinned archive", () => {
    expect(Object.keys(FFMPEG_SHA256).length).toBeGreaterThan(0);
    for (const [archive, digest] of Object.entries(FFMPEG_SHA256)) {
      expect(archive).toBeTruthy();
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it("matches the known sha256 of the empty payload", () => {
    expect(sha256Hex(new Uint8Array(0))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it("rejects an archive whose checksum does not match", () => {
    expect(checksumMatches("ffmpeg-N-130525-gb9328a5bc5-linux64-gpl.tar.xz", Buffer.from("not the archive"))).toBe(false);
    expect(checksumMatches("ffmpeg-N-130525-gb9328a5bc5-win64-gpl.zip", Buffer.from("not the archive"))).toBe(false);
    expect(checksumMatches("ffmpeg-9.1.zip", Buffer.from("not the archive"))).toBe(false);
  });

  it("accepts bytes that hash to the recorded digest and rejects a flipped byte", () => {
    const payload = Buffer.from("ffmpeg-release-test-bytes");
    const expected = sha256Hex(payload);
    expect(hashMatches(expected, payload)).toBe(true);
    const flipped = Buffer.from(payload);
    flipped[0] ^= 0xff;
    expect(hashMatches(expected, flipped)).toBe(false);
    expect(hashMatches("not-a-digest", payload)).toBe(false);
  });

  it("names dated Linux/Windows builds and versioned macOS builds", () => {
    expect(ffmpegReleaseAsset("linux", "x64")?.archives.map((archive) => archive.archive)).toEqual([
      "ffmpeg-N-130525-gb9328a5bc5-linux64-gpl.tar.xz",
    ]);
    expect(ffmpegReleaseAsset("win32", "x64")?.archives.map((archive) => archive.archive)).toEqual([
      "ffmpeg-N-130525-gb9328a5bc5-win64-gpl.zip",
    ]);
    expect(ffmpegReleaseAsset("darwin", "arm64")?.archives.map((archive) => archive.archive)).toEqual([
      "ffmpeg-9.1.zip",
      "ffprobe-9.1.zip",
    ]);
    expect(ffmpegReleaseAsset("darwin", "x64")?.archives.map((archive) => archive.archive)).toEqual([
      "ffmpeg-9.1.zip",
      "ffprobe-9.1.zip",
    ]);
  });

  it("pins every URL to a dated or versioned release, never a rolling `latest` tag", () => {
    for (const platform of ["linux", "win32", "darwin"] as const) {
      for (const arch of ["x64", "arm64"]) {
        const asset = ffmpegReleaseAsset(platform, arch);
        if (!asset) continue;
        for (const archive of asset.archives) {
          expect(archive.url).not.toMatch(/\/latest\//);
          expect(FFMPEG_SHA256[archive.archive]).toBeTruthy();
        }
      }
    }
  });

  it("refuses platforms with no pinned build and reports a structured reason", () => {
    expect(ffmpegReleaseAsset("linux", "arm64")).toBeNull();
    expect(ffmpegReleaseAsset("win32", "arm64")).toBeNull();
    expect(ffmpegReleaseAsset("freebsd", "x64")).toBeNull();
    expect(ffmpegUnsupportedReason("freebsd", "x64")).toMatch(/No pinned ffmpeg build/);
  });
});
