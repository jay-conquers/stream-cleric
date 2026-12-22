import { createHash } from "node:crypto";

/**
 * Pinned ffmpeg/ffprobe static builds.
 *
 * Linux (x64) and Windows (x64) come from the yt-dlp/FFmpeg-Builds fork
 * (https://github.com/yt-dlp/FFmpeg-Builds), pinned to a dated, retained
 * auto-build release (`autobuild-2026-12-21-22-18`, ffmpeg
 * N-130525-gb9328a5bc5) instead of the rolling `latest` tag, so the URLs and
 * hashes cannot rot when upstream moves. The sha256 values are that release's
 * published `checksums.sha256` digests.
 *
 * macOS comes from evermeet.cx (https://evermeet.cx/ffmpeg/), versioned
 * release 9.1. evermeet publishes only Intel (x86_64) static builds — no
 * native Apple Silicon binary — and those run on Apple Silicon under Rosetta
 * 2 (evermeet's own note: "the Intel binaries also run on ARM"). The two
 * darwin entries therefore point at the same Intel builds. Each binary ships
 * in its own zip (one archive for ffmpeg, one for ffprobe, no shared
 * archive), and the sha256 values were hashed from those exact downloaded
 * files (the Piper pattern), since evermeet does not publish a checksum file.
 */

export const FFMPEG_SHA256: Record<string, string> = {
  "ffmpeg-N-130525-gb9328a5bc5-linux64-gpl.tar.xz": "deaa5ff4de8e8ddf300ac75d8a6ae4ceac83913e234e0abc02071cde73eac76c",
  "ffmpeg-N-130525-gb9328a5bc5-win64-gpl.zip": "01f3b8b4e3cdc7be9cbe4b670d39d7601449df5cabba09cfe1080e2d235b04de",
  "ffmpeg-9.1.zip": "9962f7b3c01af9ac89673c91df9ef998343a280ac0857c295e2d2a301820598a",
  "ffprobe-9.1.zip": "fe81b028c213d6387a5c6b315692b3ceddcd31eb6dae55bbcae257a862573918",
};

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** True when `archive` is a pinned archive and `bytes` hash to its recorded digest. */
export function checksumMatches(archive: string, bytes: Uint8Array): boolean {
  const expected = FFMPEG_SHA256[archive];
  return !!expected && sha256Hex(bytes) === expected;
}

/** True when `bytes` hash to `expected` (a 64-char hex digest). Test helper surface. */
export function hashMatches(expected: string, bytes: Uint8Array): boolean {
  return /^[a-f0-9]{64}$/.test(expected) && sha256Hex(bytes) === expected;
}

export interface FfmpegArchive {
  /** Archive filename — also the key into `FFMPEG_SHA256` and the on-disk name. */
  archive: string;
  url: string;
  kind: "zip" | "tar.gz" | "tar.xz";
}

export interface FfmpegReleaseAsset {
  /** Every archive to download and extract. One for Linux/Windows; two for macOS (per-binary zips). */
  archives: FfmpegArchive[];
  /** Binary name to locate inside the extracted tree. */
  ffmpeg: string;
  ffprobe: string;
}

const YTDLP = "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/autobuild-2026-12-21-22-18";
const EVERMEET = "https://evermeet.cx/ffmpeg";

export function ffmpegReleaseAsset(platform: NodeJS.Platform, arch: string): FfmpegReleaseAsset | null {
  if (platform === "linux" && arch === "x64") {
    return {
      archives: [
        {
          archive: "ffmpeg-N-130525-gb9328a5bc5-linux64-gpl.tar.xz",
          url: `${YTDLP}/ffmpeg-N-130525-gb9328a5bc5-linux64-gpl.tar.xz`,
          kind: "tar.xz",
        },
      ],
      ffmpeg: "ffmpeg",
      ffprobe: "ffprobe",
    };
  }
  if (platform === "win32" && arch === "x64") {
    return {
      archives: [
        {
          archive: "ffmpeg-N-130525-gb9328a5bc5-win64-gpl.zip",
          url: `${YTDLP}/ffmpeg-N-130525-gb9328a5bc5-win64-gpl.zip`,
          kind: "zip",
        },
      ],
      ffmpeg: "ffmpeg.exe",
      ffprobe: "ffprobe.exe",
    };
  }
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    return {
      archives: [
        { archive: "ffmpeg-9.1.zip", url: `${EVERMEET}/ffmpeg-9.1.zip`, kind: "zip" },
        { archive: "ffprobe-9.1.zip", url: `${EVERMEET}/ffprobe-9.1.zip`, kind: "zip" },
      ],
      ffmpeg: "ffmpeg",
      ffprobe: "ffprobe",
    };
  }
  return null;
}

export function ffmpegUnsupportedReason(platform: NodeJS.Platform, arch: string): string {
  return `No pinned ffmpeg build is published for this computer (${platform}/${arch}).`;
}
