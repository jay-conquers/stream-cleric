/**
 * The transcript read an external agent walks to pick clips (#938).
 *
 * The candidate read only carries a bounded excerpt per candidate, and in
 * LLM-first mode there are no candidates at all. This shape is the full
 * transcript in bounded pages: timestamps and text, plus the source's label on
 * a multi-stream run. No file path, no frame, and no key is ever part of it.
 */

/** The most transcript segments one page carries. */
export const HIGHLIGHTS_TRANSCRIPT_PAGE_SEGMENTS = 60;
/** The longest one segment's text may be in an MCP read. */
export const HIGHLIGHTS_TRANSCRIPT_SEGMENT_MAX = 4_000;

export interface HighlightsTranscriptSegment {
  /** Present on a multi-stream run: the source the segment belongs to. */
  sourceKey?: string;
  /** Present on a multi-stream run: the source's display name, never its path. */
  sourceName?: string;
  startSec: number;
  endSec: number;
  text: string;
}

export interface HighlightsTranscriptPage {
  runId: string;
  /** One-based page number, clamped to the run's own page count. */
  page: number;
  pageCount: number;
  hasMore: boolean;
  /** The recording's length in seconds, or 0 when it is unknown. */
  durationSec: number;
  segments: HighlightsTranscriptSegment[];
}
