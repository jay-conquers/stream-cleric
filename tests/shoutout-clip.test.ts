import { describe, expect, it } from "vitest";
import {
  chooseClipPlayer,
  clipCatalogQuery,
  clipPlayback,
  clipPlaybackQuery,
  parseClipCatalog,
  parseClipPlayback,
  parseHelixClips,
  signedClipUrl,
} from "../src/shared/shoutout-clip";

describe("shoutout clips", () => {
  it("does not turn a Helix preview image into a video", () => {
    const clip = clipPlayback({
      id: "AwkwardHelplessSalmon",
      url: "https://clips.twitch.tv/AwkwardHelplessSalmon",
      embed_url: "https://clips.twitch.tv/embed?clip=AwkwardHelplessSalmon",
      thumbnail_url: "https://clips-media-assets2.twitch.tv/preview-480x272.jpg",
    });
    expect(clip).toEqual({
      playable: false,
      reason: "Twitch's clip list gives a page address and a preview image, not a video file. The overlay does not guess a media address from that preview.",
    });
  });

  it("plays only an https video file when one is actually provided", () => {
    expect(clipPlayback({ video_url: "https://example.com/clip.mp4" })).toEqual({
      playable: true,
      url: "https://example.com/clip.mp4",
    });
    expect(clipPlayback({ video_url: "http://example.com/clip.mp4" }).playable).toBe(false);
  });

  it("reads a Helix clip list and a website catalog", () => {
    expect(parseHelixClips({
      data: [
        { id: "Alpha", title: "One", view_count: 4, created_at: "2024-01-02T00:00:00Z", duration: 12.5, is_featured: true },
        { id: "bad slug", title: "Skip" },
      ],
    })).toEqual([
      { id: "Alpha", title: "One", views: 4, createdAt: Date.parse("2024-01-02T00:00:00Z"), durationSec: 12.5, featured: true },
    ]);
    const query = clipCatalogQuery("Ace", "LAST_MONTH", 50);
    expect(query.variables.login).toBe("Ace");
    expect(query.query).toContain("LAST_MONTH");
    expect(query.query).toContain("first:50");
    expect(parseClipCatalog({
      data: { user: { displayName: "Ace", login: "ace", clips: { edges: [{ node: { slug: "Beta", title: "Two", viewCount: 3, createdAt: "2024-02-01T00:00:00Z", durationSeconds: 8, isFeatured: false } }] } } },
    })).toMatchObject({ displayName: "Ace", login: "ace", clips: [{ id: "Beta", views: 3 }] });
    expect(parseClipCatalog({ data: { user: null } })).toBeNull();
  });

  it("builds a signed file address and falls back to the embed", () => {
    const body = clipPlaybackQuery("AwkwardHelplessSalmon");
    expect(body.variables.slug).toBe("AwkwardHelplessSalmon");
    const access = parseClipPlayback({
      data: {
        clip: {
          playbackAccessToken: { signature: "sig", value: "tok" },
          videoQualities: [
            { quality: "360", sourceURL: "https://cdn.example/360/index.mp4" },
            { quality: "1080", sourceURL: "https://cdn.example/1080/index.mp4" },
            { quality: "720", sourceURL: "http://cdn.example/nope.mp4" },
          ],
        },
      },
    });
    expect(access?.sourceURL).toBe("https://cdn.example/1080/index.mp4");
    const signed = signedClipUrl(access?.sourceURL ?? "", access?.signature ?? "", access?.value ?? "");
    expect(signed).toBe("https://cdn.example/1080/index.mp4?sig=sig&token=tok");
    expect(chooseClipPlayer({ preference: "clean", slug: "AwkwardHelplessSalmon", signedUrl: signed })).toEqual({
      mode: "video",
      slug: "AwkwardHelplessSalmon",
    });
    expect(chooseClipPlayer({ preference: "clean", slug: "AwkwardHelplessSalmon", signedUrl: null })).toEqual({
      mode: "embed",
      slug: "AwkwardHelplessSalmon",
    });
    expect(chooseClipPlayer({ preference: "official", slug: "AwkwardHelplessSalmon", signedUrl: signed })).toEqual({
      mode: "embed",
      slug: "AwkwardHelplessSalmon",
    });
    expect(chooseClipPlayer({ preference: "clean", slug: "AwkwardHelplessSalmon", signedUrl: signed, videoFailed: true }).mode).toBe("embed");
    expect(chooseClipPlayer({ preference: "clean", slug: "", signedUrl: null }).mode).toBe("none");
    expect(parseClipPlayback({ data: { clip: null } })).toBeNull();
  });
});
