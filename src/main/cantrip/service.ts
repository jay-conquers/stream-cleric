/**
 * The Cantrip connect service.
 *
 * State: unlinked -> awaiting-approval -> linked. The grant is written through
 * the sealed vault only after the control plane approves the code. Polling
 * stops at the code's hard expiry, on cancel, and on the first definitive
 * answer. A notice is a one-shot sentence the card shows until dismissed.
 *
 * Network failures are not revocation. Only a 401 from `/grants/token` proves
 * the grant is gone server-side; that path clears the local grant and sets the
 * "disconnected from the Cantrip account" notice.
 *
 * Composition is the highlights/accounts pattern: the runtime builds this
 * service lazily and the IPC layer calls it. The service imports no Electron,
 * no platform token store, no model key store, and no settings slice.
 */

import os from "node:os";
import { hostedJobsEntitled, verificationUrlProblem, type CantripStatus, type CantripSubscription } from "../../shared/cantrip";
import { redactError } from "../../shared/redact";
import type { ConfigGuard } from "../../shared/config-guard";
import { CantripApiError, CantripClient, CantripTokenManager, cantripBaseUrl, type CantripDeviceToken } from "./client";
import { CantripGrantStore, type CantripGrant } from "./grant-store";
import type { CantripPoolSync } from "./pool-sync";

/** The one sentence the card shows after a server-side disconnect. */
export const CANTRIP_REVOKED_NOTICE = "This install was disconnected from the Cantrip account.";

/** The delivered-code sentence. */
export const CANTRIP_CODE_USED_NOTICE = "That code was already used — start again.";

/** The expired-code sentence. */
export const CANTRIP_CODE_EXPIRED_NOTICE = "That code expired. Start again.";

export interface CantripServiceOptions {
  configDir: string;
  fetchImpl?: typeof fetch;
  openExternal?: (url: string) => Promise<void>;
  log?: (message: string) => void;
  now?: () => number;
  hostname?: () => string;
  /** The configured API origin. Tests and loopback development pass one. */
  baseUrl?: string;
  env?: NodeJS.ProcessEnv;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  guard?: ConfigGuard;
}

export class CantripService {
  private readonly baseUrl: string;
  private readonly client: CantripClient;
  private readonly tokens: CantripTokenManager;
  private readonly store: CantripGrantStore;
  private readonly now: () => number;
  private readonly hostname: () => string;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly pollIntervalMs: number;
  private readonly openExternal?: (url: string) => Promise<void>;
  private readonly log: (message: string) => void;
  private grant: CantripGrant | null = null;
  private subscription: CantripSubscription | null = null;
  private notice: string | null = null;
  private reachable = true;
  private installLabel = "";
  private cancelled = false;
  private state: CantripStatus = { state: "unlinked", notice: null };
  private poolSyncEngine: CantripPoolSync | null = null;

  constructor(options: CantripServiceOptions) {
    this.baseUrl = (options.baseUrl?.trim() || cantripBaseUrl(options.env)).replace(/\/+$/, "");
    this.now = options.now ?? Date.now;
    this.hostname = options.hostname ?? (() => os.hostname());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.pollIntervalMs = Math.max(1, options.pollIntervalMs ?? 3_000);
    this.openExternal = options.openExternal;
    this.log = options.log ?? (() => undefined);
    const fetchImpl = options.fetchImpl ?? fetch;
    this.client = new CantripClient({
      baseUrl: this.baseUrl,
      fetchImpl,
      // Job routes get their bearer through the one token manager. The refresh
      // token stays in this service's grant (and the vault); the client never
      // sees it stored.
      accessToken: async () => {
        const grant = this.grant;
        if (!grant) throw new Error("Cantrip is not connected.");
        return (await this.tokens.get(grant.refreshToken)).accessToken;
      },
    });
    this.tokens = new CantripTokenManager(this.client, this.now);
    this.store = new CantripGrantStore(options.configDir, options.guard);
    this.loadGrant();
  }

  /** Current connect state. When linked, also reads the plan. */
  async status(): Promise<CantripStatus> {
    if (this.state.state !== "linked" || !this.grant) return this.view();
    try {
      const token = await this.tokens.get(this.grant.refreshToken);
      this.subscription = await this.client.readSubscription(token.accessToken);
      this.reachable = true;
    } catch (err) {
      if (this.isRevoked(err)) {
        this.revokeLocally();
        return this.view();
      }
      this.reachable = false;
      this.log(`could not read the Cantrip plan: ${redactError(err)}`);
    }
    return this.view();
  }

  /**
   * Start the device grant. The verification page is checked before it opens:
   * https, and the same origin as the configured base URL. A loopback base URL
   * may use http for local development. A refusal throws and never opens.
   */
  async beginConnect(installLabel?: string): Promise<CantripStatus> {
    if (this.state.state === "linked") return this.status();
    if (this.state.state === "awaiting-approval") return this.view();
    this.notice = null;
    const label = installLabel?.trim() || this.hostname();
    const code = await this.client.requestDeviceCode(label ? { installLabel: label } : {});
    const problem = verificationUrlProblem(code.verificationUrl, this.baseUrl);
    if (problem) throw new Error(problem);
    this.installLabel = label;
    this.cancelled = false;
    const lifetimeMs = Math.min(code.expiresIn, 600) * 1000;
    this.state = {
      state: "awaiting-approval",
      userCode: code.userCode,
      expiresAt: this.now() + lifetimeMs,
      verificationUrl: code.verificationUrl,
      notice: null,
    };
    try {
      if (!this.openExternal) throw new Error("No browser opener is available.");
      await this.openExternal(code.verificationUrl);
    } catch (err) {
      // The code is still good; the person can reach the page themselves.
      this.log(`could not open the Cantrip page: ${redactError(err)}`);
    }
    void this.pollDevice(code.deviceCode, this.state.expiresAt);
    return this.view();
  }

  /** Stop waiting. Nothing is saved. */
  async cancelConnect(): Promise<CantripStatus> {
    this.cancelled = true;
    if (this.state.state === "awaiting-approval") {
      this.notice = null;
      this.state = { state: "unlinked", notice: null };
    }
    return this.view();
  }

  /** Remove the local grant and in-memory tokens. No server call. */
  async disconnect(): Promise<CantripStatus> {
    this.cancelled = true;
    this.tokens.clear();
    this.store.clear();
    this.grant = null;
    this.subscription = null;
    this.reachable = true;
    this.notice = this.store.notice() || null;
    this.state = { state: "unlinked", notice: this.notice };
    return this.view();
  }

  /** Clear the one-shot notice. */
  async dismissNotice(): Promise<CantripStatus> {
    this.notice = null;
    this.state = this.stateWithNotice(null);
    return this.view();
  }

  /** Stop polling for a shutdown. */
  stop(): void {
    this.cancelled = true;
  }

  /** Whether a grant is loaded right now. Synchronous; used by startup recovery. */
  isLinked(): boolean {
    return this.state.state === "linked" && this.grant !== null;
  }

  /** The typed job client the hosted orchestrator drives. Token custody stays here. */
  jobClient(): CantripClient {
    return this.client;
  }

  /** The linked grant's id, for the per-account pool-sync ledger. */
  grantId(): string | null {
    return this.grant?.grantId ?? null;
  }

  /**
   * Attach the pool-sync engine (Wave 5.6). Attaching while linked is the
   * service-start trigger: a grant loaded from the vault syncs immediately.
   */
  attachPoolSync(engine: CantripPoolSync | null): void {
    this.poolSyncEngine = engine;
    if (engine && this.isLinked()) engine.requestSync("service-start");
  }

  /** The attached pool-sync engine, if any. */
  poolSync(): CantripPoolSync | null {
    return this.poolSyncEngine;
  }

  private loadGrant(): void {
    const grant = this.store.load();
    const notice = this.store.notice();
    if (!grant) {
      this.notice = notice || null;
      this.state = { state: "unlinked", notice: this.notice };
      return;
    }
    this.grant = grant;
    this.notice = notice || null;
    this.state = {
      state: "linked",
      installName: grant.installName,
      scopes: grant.scopes,
      linkedAt: grant.linkedAt,
      subscription: null,
      hostedJobsEntitled: false,
      reachable: true,
      notice: this.notice,
    };
  }

  private async pollDevice(deviceCode: string, expiresAt: number): Promise<void> {
    while (!this.cancelled) {
      if (this.state.state !== "awaiting-approval") return;
      if (this.now() >= expiresAt) {
        this.finishWithNotice(CANTRIP_CODE_EXPIRED_NOTICE);
        return;
      }
      const wait = Math.min(this.pollIntervalMs, Math.max(0, expiresAt - this.now()));
      if (wait > 0) await this.sleep(wait);
      if (this.cancelled || this.state.state !== "awaiting-approval") return;
      if (this.now() >= expiresAt) {
        this.finishWithNotice(CANTRIP_CODE_EXPIRED_NOTICE);
        return;
      }
      let answer: CantripDeviceToken;
      try {
        answer = await this.client.pollDeviceToken(deviceCode);
      } catch (err) {
        // A transient failure is not an answer. Keep waiting until the hard stop.
        this.log(`could not check the Cantrip code: ${redactError(err)}`);
        continue;
      }
      if (this.cancelled || this.state.state !== "awaiting-approval") return;
      switch (answer.status) {
        case "pending":
          continue;
        case "expired":
          this.finishWithNotice(CANTRIP_CODE_EXPIRED_NOTICE);
          return;
        case "delivered":
          this.finishWithNotice(CANTRIP_CODE_USED_NOTICE);
          return;
        case "approved":
          await this.saveApproved(answer);
          return;
      }
    }
  }

  private async saveApproved(answer: Extract<CantripDeviceToken, { status: "approved" }>): Promise<void> {
    const grant: CantripGrant = {
      refreshToken: answer.refreshToken,
      grantId: answer.grantId,
      installName: this.installLabel || this.hostname(),
      scopes: answer.scopes,
      linkedAt: new Date(this.now()).toISOString(),
    };
    try {
      await this.store.save(grant);
    } catch (err) {
      this.finishWithNotice(redactError(err));
      return;
    }
    this.grant = grant;
    this.tokens.clear();
    this.subscription = null;
    this.reachable = true;
    this.notice = null;
    this.state = {
      state: "linked",
      installName: grant.installName,
      scopes: grant.scopes,
      linkedAt: grant.linkedAt,
      subscription: null,
      hostedJobsEntitled: false,
      reachable: true,
      notice: null,
    };
    this.poolSyncEngine?.requestSync("connect");
  }

  private finishWithNotice(notice: string): void {
    this.notice = notice;
    this.state = { state: "unlinked", notice };
  }

  private revokeLocally(): void {
    this.tokens.clear();
    this.store.clear();
    this.grant = null;
    this.subscription = null;
    this.reachable = true;
    this.notice = CANTRIP_REVOKED_NOTICE;
    this.state = { state: "unlinked", notice: this.notice };
  }

  private isRevoked(err: unknown): boolean {
    return err instanceof CantripApiError && err.status === 401 && err.route === "/grants/token";
  }

  private stateWithNotice(notice: string | null): CantripStatus {
    const current = this.state;
    switch (current.state) {
      case "unlinked":
        return { state: "unlinked", notice };
      case "awaiting-approval":
        return { ...current, notice };
      case "linked":
        return { ...current, notice };
    }
  }

  private view(): CantripStatus {
    const current = this.state;
    switch (current.state) {
      case "unlinked":
        return { state: "unlinked", notice: this.notice };
      case "awaiting-approval":
        return { ...current, notice: this.notice };
      case "linked":
        return {
          ...current,
          installName: this.grant?.installName ?? current.installName,
          scopes: this.grant?.scopes ?? current.scopes,
          linkedAt: this.grant?.linkedAt ?? current.linkedAt,
          subscription: this.subscription,
          hostedJobsEntitled: hostedJobsEntitled(this.subscription),
          reachable: this.reachable,
          notice: this.notice,
        };
    }
  }
}

export { verificationUrlProblem };
