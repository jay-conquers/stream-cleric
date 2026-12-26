# Highlights from a past stream

Highlights usually builds a reel from a local recording. When there is no
recording, it can build one from a past stream instead.

Pick the stream under **Past streams** on the Highlights page. While you were
live, the app saved the stream's chat and alert signals. It shortlists the
moments from those signals and the stream's markers, the same way it does for a
recording. You review the picks and the order as usual. At review time the app
creates clips on Twitch, downloads them, and builds the reel from those clips
through the normal approval flow. It does not need a local recording.

## Before the first one

Log in to Twitch again under Settings → Accounts to grant the clip-making
permission. The per-scope line on that page says what is missing. Your existing
sign-in keeps working for everything else; nothing else has to be set up again.

## What clips mean on your channel

- Clips made this way are **public** on your channel.
- The app **cannot delete** a clip once it is made. Delete clips in the
  channel's Clips Manager on Twitch.
- Only **landscape** streams work for now.
- A stream whose VOD is gone, is still processing, or was never stored cannot
  be used. The picker says why on that row. The usual line is: "No VOD found —
  it may have expired, still be processing, or VOD storage is off for the
  channel."
- A muted section of the VOD can leave a moment without usable audio. Those
  picks are badged **Muted on stream** in review.

If several VODs match a stream, the picker says so and the row cannot be
started yet. Choosing between them is not available.

## How long past streams are kept

Sessions are kept for the newest 50 streams or 30 days, whichever comes first.
A stream you have already started a run from stays on the list.

## Compilations

A compilation is one reel built from more than one stream. It works like any
other highlights run — shortlist, picks, review, thumbnails, export or publish
— but its moments may come from several recordings, several past streams, or a
mix of both. You can start one in any of three ways:

- **From one run's picks.** Save a run's current picks to the pool with the
  checkbox on its review card. That is the same as picking the moments and
  saying "keep these for later."
- **From the pool.** Pick saved moments in the pool browser and assemble them
  into a new run. The moments play in collection order, then in the order they
  were saved.
- **From several streams at once.** Start a run with more than one recording
  or past stream selected. The picker shows the combined footage and warns you
  when the same stream is selected twice.

The pool is a shelf of saved moments that outlives the run it came from. A
moment keeps its source, its range, why it was picked, a little of what was
said, and — for a Twitch clip — a copy of the clip media it needs. You can tag
moments with **collections**, which work as labels: a moment can sit in more
than one, and removing a collection leaves its moments in the pool, unsorted.

Each moment shows whether it can be used right now:

- **Ready** — the recording or clip is where the app expects it.
- **Ready, copied** — the moment's media was copied into the pool, so it still
  works after the original recording is deleted.
- **Waiting for media** — the run it came from is still fetching its clips.
- **Can be fetched again** — the copied media is gone, but the moment can be
  rebuilt from its clip or past stream.
- **Unavailable** — the media is gone and cannot be rebuilt. The row says why.

A compilation's length is a **soft target**, not a limit. Set it on the review
screen or in the Highlights settings, and the selection step proposes as many
moments as it takes to approach that length across all the streams. Nothing is
refused for being short or long, and a weak moment is never added just to hit
the number. With no target set, picking keeps the usual one-reel ceiling.

When you publish a compilation, each stream gets its own VOD thumbnail from
its own generated pair, and the grouped description names every stream and its
picks. A stream with no thumbnail pick keeps YouTube's own image; the app says
so rather than borrowing another stream's pick.

### From an assistant

The same work is available over MCP:

- `highlights_sources_read` lists recordings and past streams with their ids
  and whether each can be used in a compilation.
- `highlights_run_start` starts a single-source run as before, or a compilation
  when given an ordered list of source ids and session ids.
- `highlights_candidates_read` shows a run's candidates, grouped by stream.
- `highlights_selection_save`, `highlights_proposal_submit`, and
  `highlights_proposal_revise` take candidate ids and keep each pick with its
  own stream.
- `highlights_thumbnail_choose` chooses the reel thumbnail or one stream's VOD
  thumbnail.
- `highlights_pool_read` lists saved moments and collections without any file
  path.
- `highlights_pool_save` saves a run's picks to the pool, with its collections.
- `highlights_pool_remove` removes a saved moment or a collection.
- `highlights_compilation_start` assembles a compilation from saved moments.

