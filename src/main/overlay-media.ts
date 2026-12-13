/**
 * Copies a picked image or video into overlay-media and serves it by id.
 * The layout file stores the id. The socket and the page never see a path.
 */

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { sniffImage, sniffVideo } from "../shared/alert-media";
import {
  LAYOUT_AUDIO_BYTES,
  LAYOUT_IMAGE_BYTES,
  LAYOUT_VIDEO_BYTES,
  mediaLimitMessage,
} from "../shared/overlay-widgets";
import { writePrivateBytes } from "../shared/private-file";

const MEDIA_ID = /^[a-f0-9]{16,64}$/;
const PREFIX = "/overlay/layout-media/";

export function layoutMediaDir(dir: string): string {
  return path.join(dir, "overlay-media");
}

export async function importLayoutMedia(dir: string, source: string, kind: "image" | "video" | "sound"): Promise<string> {
  const file = path.resolve(source);
  if (!file || file.includes("\0")) throw new Error(mediaPrompt(kind));
  const limit = kind === "image" ? LAYOUT_IMAGE_BYTES : kind === "video" ? LAYOUT_VIDEO_BYTES : LAYOUT_AUDIO_BYTES;
  // The size is judged from the stat, so an oversized file is refused
  // before its bytes are read into memory.
  let stat: Awaited<ReturnType<typeof fs.promises.stat>>;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    throw new Error(mediaPrompt(kind));
  }
  if (!stat.isFile()) throw new Error(mediaPrompt(kind));
  if (stat.size > limit) throw new Error(mediaLimitMessage(kind === "sound" ? "audio" : kind, stat.size));
  let bytes: Buffer;
  try {
    bytes = await fs.promises.readFile(file);
  } catch {
    throw new Error(mediaPrompt(kind));
  }
  const mime = kind === "image" ? sniffImage(bytes) : kind === "video" ? sniffVideo(bytes) : sniffAudio(bytes);
  if (!mime) throw new Error(mediaPrompt(kind));
  const id = randomBytes(16).toString("hex");
  await writePrivateBytes(path.join(layoutMediaDir(dir), id), bytes);
  return id;
}

export async function readLayoutMedia(dir: string, id: string): Promise<{ bytes: Buffer; mime: string } | null> {
  if (!MEDIA_ID.test(id)) return null;
  const root = path.resolve(layoutMediaDir(dir));
  const resolved = path.resolve(root, id);
  if (resolved !== path.join(root, id)) return null;
  try {
    const realRoot = await fs.promises.realpath(root);
    const real = await fs.promises.realpath(resolved);
    if (real !== path.join(realRoot, id)) return null;
    const stat = await fs.promises.stat(real);
    if (!stat.isFile() || stat.size <= 0 || stat.size > LAYOUT_VIDEO_BYTES) return null;
    const bytes = await fs.promises.readFile(real);
    const mime = sniffImage(bytes) ?? sniffVideo(bytes) ?? sniffAudio(bytes);
    return mime ? { bytes, mime } : null;
  } catch {
    return null;
  }
}

export async function serveLayoutMedia(dir: string, res: ServerResponse, pathname: string): Promise<void> {
  const id = decodeMediaId(pathname);
  const media = id ? await readLayoutMedia(dir, id) : null;
  if (!media) {
    res.writeHead(404, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end();
    return;
  }
  res.writeHead(200, {
    "Content-Type": media.mime,
    "Content-Length": media.bytes.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(media.bytes);
}

function mediaPrompt(kind: "image" | "video" | "sound"): string {
  if (kind === "image") return "Choose a PNG, JPEG, GIF, or WebP image.";
  if (kind === "video") return "Choose an MP4 or WebM video.";
  return "Choose an MP3, Ogg, or WAV sound.";
}

function sniffAudio(bytes: Buffer): string | null {
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WAVE") return "audio/wav";
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString("ascii") === "OggS") return "audio/ogg";
  if (bytes.length >= 3 && bytes.subarray(0, 3).toString("ascii") === "ID3") return "audio/mpeg";
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "audio/mpeg";
  return null;
}

function decodeMediaId(pathname: string): string {
  if (!pathname.startsWith(PREFIX)) return "";
  try {
    return decodeURIComponent(pathname.slice(PREFIX.length));
  } catch {
    return "";
  }
}
