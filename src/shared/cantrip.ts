/**
 * Cantrip hosting: the shapes the window sees.
 *
 * A grant is custody on this machine. The renderer never receives the refresh
 * token, the access token, or any other credential: only the connect state,
 * the install's display fields, and an optional subscription summary. The
 * plan's `counts` field is optional by contract; a later server wave may add
 * it, and the card hides it while it is absent.
 */

/** The scopes a grant carries, exactly as the control plane names them. */
export const CANTRIP_SCOPES = ["jobs:submit", "pool:sync", "subscription:read", "jobs:results"] as const;

export type CantripScope = (typeof CANTRIP_SCOPES)[number];

/** Plain words for the card. An unknown scope stays visible as its own name. */
export function cantripScopeLabel(scope: string): string {
  switch (scope) {
    case "jobs:submit":
      return "Run highlight jobs";
    case "pool:sync":
      return "Sync your pool";
    case "subscription:read":
      return "Read your plan";
    case "jobs:results":
      return "Read job results";
    default:
      return scope;
  }
}

/** The subscription summary as the card needs it. Counts are optional. */
export interface CantripSubscription {
  tier: string | null;
  status: string | null;
  counts: Record<string, number> | null;
}

export type CantripStatus =
  | { state: "unlinked"; notice: string | null }
  | {
      state: "awaiting-approval";
      userCode: string;
      expiresAt: number;
      verificationUrl: string;
      notice: string | null;
    }
  | {
      state: "linked";
      installName: string;
      scopes: string[];
      linkedAt: string;
      subscription: CantripSubscription | null;
      /**
       * Whether this plan can start a hosted highlights job. The server is
       * still the authority; this is what lets the start area offer the
       * destination without a dead control.
       */
      hostedJobsEntitled: boolean;
      reachable: boolean;
      notice: string | null;
    };

/**
 * Hosted highlights entitlement, derived from the subscription summary.
 *
 * The ledger grants included counts for Max and for the highlights add-on, so
 * the count is the signal, never a guess from the tier string. A plan in
 * trialing, active, or past_due may run jobs; anything else may not. The
 * server remains the authority: a preflight or submit refusal still surfaces
 * by name.
 */
export function hostedJobsEntitled(subscription: CantripSubscription | null): boolean {
  if (!subscription) return false;
  const status = subscription.status?.trim().toLowerCase();
  if (status !== "trialing" && status !== "active" && status !== "past_due") return false;
  if (subscription.tier?.trim().toLowerCase() === "max") return true;
  const included = subscription.counts?.includedGranted;
  return typeof included === "number" && Number.isFinite(included) && included > 0;
}

/** One source as `/jobs/preflight` quotes it. Times are seconds in media-object time. */
export interface CantripPreflightSource {
  key: string;
  freshOrKept: string;
  mediaSeconds: number;
  keptClaimRejected?: boolean;
}

/** The preflight quote: the server's own count, per source. */
export interface CantripPreflightQuote {
  quoteId: string;
  countsNeeded: number;
  sources: CantripPreflightSource[];
  expiresAt: string | null;
}

/**
 * The control plane's per-source job state. Counts are optional by contract;
 * `chargedCounts` is the ledger's final word for the source.
 */
export interface CantripJobSourceState {
  key: string;
  state: string;
  counts: Record<string, number> | null;
  chargedCounts: Record<string, number> | null;
}

/** One job as `GET /jobs/:id` answers it. Fields this wave does not read are omitted. */
export interface CantripJobView {
  id: string;
  status: string;
  sources: CantripJobSourceState[];
  countsCharged: number;
  releasedCounts: number;
  resultPrefix: string | null;
  materialExpiresAt: string | null;
  reportLines: string[];
}

/** One presigned PUT target from `POST /jobs/:id/uploads`. */
export interface CantripUploadTarget {
  key: string;
  uploadUrl: string;
  objectKey: string;
}

/**
 * A VOD source's upload declaration (Wave 5.5). The server binds the presigned
 * PUT to this sha256 + size and verifies both at completion. File sources
 * declare nothing.
 */
export interface CantripUploadDeclaration {
  sizeBytes: number;
  sha256: string;
}

/** One source's candidates envelope location from `GET /jobs/:id/candidates`. */
export interface CantripCandidatesSource {
  key: string;
  downloadUrl: string;
  expiresAt: string | null;
}

export interface CantripCandidatesListing {
  jobId: string;
  sources: CantripCandidatesSource[];
}

/** The worker's candidates envelope, in media-object time. */
export interface CantripCandidatesEnvelope {
  protocol: number;
  unitId: string;
  jobId: string;
  sourceKey: string;
  stage: string;
  transcript: { segments: EnvelopeTranscriptSegment[] };
  scan: { peaks: unknown[]; silence: unknown[]; scenes: unknown[] };
  candidates: { candidates: EnvelopeCandidate[]; quiet: boolean };
}

export interface EnvelopeTranscriptWord {
  start: number;
  end: number;
  word: string;
}

export interface EnvelopeTranscriptSegment {
  start: number;
  end: number;
  text: string;
  words: EnvelopeTranscriptWord[];
}

export interface EnvelopeCandidate {
  startSec: number;
  endSec: number;
  score: number;
  reasons: { loudness: number; chat: number; events: number; keywords: number; shape?: number; scene?: number };
  seeds: ("loudness" | "signal")[];
  sourceKey?: string;
  parts?: { startSec: number; endSec: number }[];
}

/** The hosted stages this wave renders, plus the control plane's terminal states. */
export const HOSTED_STAGES = [
  "preparing",
  "fetching-clips",
  "awaiting-confirmation",
  "uploading",
  "transcribing",
  "awaiting-selection",
  "rendering",
  "downloading",
  "awaiting-ledger",
  "returning",
  "completed",
  "failed",
  "cancelled",
  "expired",
] as const;

export type HostedStage = (typeof HOSTED_STAGES)[number];

/** The run card's words for each hosted stage. */
export const HOSTED_STAGE_LABELS: Record<HostedStage, string> = {
  preparing: "Preparing segments",
  "fetching-clips": "Fetching clips from Twitch",
  "awaiting-confirmation": "Waiting for your start",
  uploading: "Uploading segments to Cantrip",
  transcribing: "Cantrip is transcribing",
  "awaiting-selection": "Candidates ready to review",
  rendering: "Rendering on Cantrip",
  downloading: "Downloading your reel",
  "awaiting-ledger": "Waiting on the Cantrip ledger",
  returning: "Cantrip is returning results",
  completed: "Cantrip finished the job",
  failed: "Cantrip reported a failure",
  cancelled: "Cancelled on Cantrip",
  expired: "The hosted job expired",
};

/** The additive hosted block a run view carries when a sidecar is present. */
export interface HostedRunBlock {
  /** Empty until the job is submitted. */
  jobId: string;
  stage: HostedStage;
  detail: string;
}

/** One source in the start confirmation panel. */
export interface HostedQuoteSource {
  key: string;
  /** `fresh` or `kept`, exactly as preflight named it. */
  freshOrKept: string;
  mediaSeconds: number;
  keptClaimRejected?: boolean;
  /** True when prep found no candidate moments, so this source needs no upload. */
  quiet?: boolean;
  /** Why a VOD source was left out of the job, named in the quote when present. */
  excludedReason?: string;
}

/** The quote view the start panel shows, plus the prepared run it belongs to. */
export interface HostedQuoteView {
  runId: string;
  quoteId: string;
  countsNeeded: number;
  sources: HostedQuoteSource[];
  /** Sources prep found quiet; they are not uploaded and quote no counts. */
  quietSources: string[];
  totalUploadBytes: number;
  /** Rough upload time in minutes at the assumed 10 Mbps uplink. */
  roughUploadMinutes: number;
  expiresAt: string | null;
}

/** The assumed uplink for the quote's rough upload estimate (bits per second). */
export const HOSTED_UPLOAD_BITS_PER_SECOND = 10_000_000;

/** Rough upload minutes for a byte count at `HOSTED_UPLOAD_BITS_PER_SECOND`. */
export function hostedUploadMinutes(bytes: number): number {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  return (safe * 8) / HOSTED_UPLOAD_BITS_PER_SECOND / 60;
}

/**
 * The input `app:cantrip-prepare-hosted` accepts: recording file paths and/or
 * archived session ids, in the order the person chose them. A session is
 * resolved through the same binding path the local start doors use.
 */
export interface HostedPrepareInput {
  recordings: string[];
  sessions?: string[];
  /** Pool entry ids, when the hosted run is created from saved moments (Wave 5.6). */
  poolEntryIds?: string[];
  /** Confirm two selected sessions that bind the same VOD (design §8.3). */
  confirmDuplicateVod?: boolean;
}

/** The normalized create input the orchestrator hands the service. */
export interface HostedCreateInput {
  recordings: string[];
  sessions: string[];
  /** Pool entry ids, when the run is created from saved moments. */
  poolEntryIds?: string[];
  confirmDuplicateVod: boolean;
}

/**
 * One pick on the wire (Wave 5.4). Times are seconds in media-object time,
 * the timeline the uploaded bundle is concatenated on. Only the wire
 * manifest's source key and a range ever cross; no path, credential, or model
 * key is carried here.
 */
export interface CantripPick {
  sourceKey: string;
  startSec: number;
  endSec: number;
}

/** The exact body `POST /jobs/:id/picks` accepts. */
export interface CantripPicksInput {
  picks: CantripPick[];
}

/** One source the server says it charged at cancel time. */
export interface CantripChargedSource {
  sourceKey: string;
  counts: Record<string, number> | null;
}

/** `POST /jobs/:id/cancel` → the job, the sources already debited, and what released. */
export interface CantripCancelResult {
  job: CantripJobView;
  chargedSources: CantripChargedSource[];
  releasedCounts: number;
}

/** One rendered (or gap) source line from `GET /jobs/:id/result` (Wave 5.2). */
export interface CantripResultLine {
  sourceKey: string;
  outcome: string;
  counts: Record<string, number> | null;
  resultRef: string | null;
  /** A presigned GET for the rendered segment; present only on rendered lines. */
  downloadUrl: string | null;
}

/** `GET /jobs/:id/result` → the job's own record of what was rendered and what was not. */
export interface CantripJobResult {
  jobId: string;
  status: string;
  resultPrefix: string | null;
  releasedCounts: number;
  sources: CantripResultLine[];
  /** Source keys the server left out of the reel. */
  gaps: string[];
}

/**
 * The confirm panel's data for converting a hosted run to a local one. The
 * already-debited counts stay debited when the job is cancelled; the
 * undebited reservation releases. This view names both so the person sees
 * what a conversion costs before confirming.
 */
export interface HostedConvertPreview {
  runId: string;
  jobId: string;
  /** Counts already debited on the current job view (per charged source, summed). */
  debitedCounts: number;
  /** The per-source charged rows, for the panel's own naming. */
  chargedSources: CantripChargedSource[];
  /** True when the job has not been submitted yet (nothing to cancel). */
  unsubmitted: boolean;
}

/**
 * The verification page may open only when it is https and its origin equals
 * the configured API origin. A loopback API origin may use http so a local
 * development control plane works without TLS. Returns the refusal sentence,
 * or null when the page is safe to open.
 *
 * This is the one rule: the connect service refuses the page before opening it,
 * and the desktop's external-link allowlist accepts exactly the pages this
 * returns null for.
 */
export function verificationUrlProblem(verificationUrl: string, baseUrl: string): string | null {
  let page: URL;
  let base: URL;
  try {
    page = new URL(verificationUrl);
    base = new URL(baseUrl);
  } catch {
    return "Cantrip sent a verification page this app will not open.";
  }
  if (page.protocol !== "https:" && page.protocol !== "http:") {
    return "Cantrip sent a verification page this app will not open.";
  }
  if (page.protocol === "http:" && !isLoopback(base)) {
    return "Cantrip sent an insecure verification page. This app will not open it.";
  }
  if (page.origin !== base.origin) {
    return "Cantrip sent a verification page for another site. This app will not open it.";
  }
  return null;
}

function isLoopback(url: URL): boolean {
  if (url.protocol !== "http:") return false;
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]";
}
