// SPDX-License-Identifier: GPL-3.0-only
// Phase 3 Reference CMP Service (AX-2A / AX-2B / AX-2C).
// Pure TypeScript (browser & Node compatible) — single authoritative tenant-scoped
// consent store, linked Agent IDs, scoped delegations, x401 verifier, and idempotent outbox.

import type {
  CmpAgentDelegation,
  CmpCapabilityResponse,
  CmpDelegationAction,
  CmpPhase3FeatureFlags,
  ConsentExecutionReceipt,
  HumanConsentDecision,
  LinkedAgentRecord,
  OriginWalletId,
  TrustQuality,
  X401Challenge,
} from './contracts';

function generateId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export interface DownstreamConsentOutboxAdapter {
  dispatch(receipt: ConsentExecutionReceipt): Promise<void> | void;
}

export interface Phase3CmpServiceOptions {
  tenant: string;
  controllerOrigin: string;
  flags?: Partial<CmpPhase3FeatureFlags>;
  supportedOriginWallets?: OriginWalletId[];
  /** Optional live authority-fingerprint lookup (e.g. from verifier facade / Derived Passkey registry). */
  resolveAuthorityFingerprint?: (
    principalId: string,
    tenant: string
  ) => Promise<string | undefined> | string | undefined;
  /** Optional downstream processing integration adapter (e.g. analytics / tag gate). */
  outboxAdapter?: DownstreamConsentOutboxAdapter;
  nowMs?: () => number;
}

export class Phase3CmpReferenceService {
  private readonly tenant: string;
  private readonly controllerOrigin: string;
  private flags: CmpPhase3FeatureFlags;
  private readonly supportedOriginWallets: OriginWalletId[];
  private readonly resolveAuthorityFingerprint?: Phase3CmpServiceOptions['resolveAuthorityFingerprint'];
  private readonly outboxAdapter?: DownstreamConsentOutboxAdapter;
  private readonly nowMs: () => number;

  private readonly decisions = new Map<string, HumanConsentDecision>();
  private readonly linkedAgents = new Map<string, LinkedAgentRecord>();
  private readonly linkIdempotency = new Map<string, string>();
  private readonly grants = new Map<string, CmpAgentDelegation>();
  private readonly receiptsByKey = new Map<string, ConsentExecutionReceipt>();
  private readonly x401Challenges = new Map<
    string,
    { challenge: X401Challenge; consumed: boolean }
  >();

  constructor(options: Phase3CmpServiceOptions) {
    this.tenant = options.tenant;
    this.controllerOrigin = options.controllerOrigin;
    this.flags = {
      phase3Enabled: false,
      agentMutationsEnabled: false,
      nativeEnrollmentEnabled: false,
      registryWriteEnabled: false,
      deviceRecoveryEnabled: false,
      ...options.flags,
    };
    this.supportedOriginWallets = options.supportedOriginWallets ?? [
      'concordium-idp',
      'eudi-pid',
      'eudi-age',
      'google-mdl',
      'apple-mdl',
    ];
    this.resolveAuthorityFingerprint = options.resolveAuthorityFingerprint;
    this.outboxAdapter = options.outboxAdapter;
    this.nowMs = options.nowMs ?? Date.now;
  }

  getCapabilities(): CmpCapabilityResponse {
    return {
      contractVersion: 'ao-1a-v1',
      tenant: this.tenant,
      flags: { ...this.flags },
      supportedOriginWallets: [...this.supportedOriginWallets],
      signerMode: this.flags.nativeEnrollmentEnabled ? 'isolated-web-signer' : 'derived-passkey',
      humanWithdrawalAlwaysEnabled: true,
    };
  }

  updateFlags(patch: Partial<CmpPhase3FeatureFlags>): CmpPhase3FeatureFlags {
    this.flags = { ...this.flags, ...patch };
    return { ...this.flags };
  }

  // ── Authoritative Human Privacy Consent ──────────────────────────────────

  recordHumanDecision(params: {
    principalId: string;
    purpose: string;
    policyVersion: string;
    decision: 'allow' | 'deny';
  }): HumanConsentDecision {
    if (!params.principalId.trim() || !params.purpose.trim() || !params.policyVersion.trim()) {
      throw new Error('principalId, purpose, and policyVersion are required');
    }
    const nowIso = new Date(this.nowMs()).toISOString();
    const record: HumanConsentDecision = {
      choiceId: generateId('choice'),
      tenant: this.tenant,
      controllerOrigin: this.controllerOrigin,
      principalId: params.principalId.trim(),
      purpose: params.purpose.trim(),
      policyVersion: params.policyVersion.trim(),
      decision: params.decision,
      recordedAt: nowIso,
      updatedAt: nowIso,
    };
    this.decisions.set(record.choiceId, record);
    return { ...record };
  }

  /**
   * Human consent withdrawal ALWAYS succeeds regardless of Phase 3 agent mutation flags.
   */
  withdrawHumanDecision(choiceId: string, principalId: string): HumanConsentDecision | undefined {
    const existing = this.decisions.get(choiceId);
    if (!existing || existing.principalId !== principalId) return undefined;
    existing.decision = 'withdrawn';
    existing.updatedAt = new Date(this.nowMs()).toISOString();
    return { ...existing };
  }

  /**
   * Enforces consent-before-tracking: returns true ONLY when a validated, non-withdrawn
   * `allow` decision exists for this principal, purpose, and exact policyVersion.
   */
  isTrackingAllowed(principalId: string, purpose: string, policyVersion: string): boolean {
    let latest: HumanConsentDecision | undefined;
    for (const d of this.decisions.values()) {
      if (
        d.principalId === principalId &&
        d.purpose === purpose &&
        d.policyVersion === policyVersion
      ) {
        if (!latest || d.updatedAt >= latest.updatedAt) latest = d;
      }
    }
    return latest?.decision === 'allow';
  }

  // ── Tenant-Scoped Linked Agents (AX-2A) ──────────────────────────────────

  linkAgent(params: {
    idempotencyKey: string;
    ownerPrincipalId: string;
    agentDid: string;
    holderKeyThumbprint: string;
    accountAuthorityFingerprint: string;
    registryTokenCoordinate?: string;
    cardHashHex?: string;
  }): { agent: LinkedAgentRecord; deduplicated: boolean } {
    if (!this.flags.phase3Enabled || !this.flags.registryWriteEnabled) {
      throw new Error('Phase 3 Agent ID linking is disabled by feature flags');
    }
    const idemKey = `${params.ownerPrincipalId}:${params.idempotencyKey}`;
    const existingId = this.linkIdempotency.get(idemKey);
    if (existingId) {
      const existing = this.linkedAgents.get(existingId);
      if (existing) return { agent: { ...existing }, deduplicated: true };
    }
    // Prevent another principal from overwriting an active linked agent DID in this tenant.
    for (const active of this.linkedAgents.values()) {
      if (
        active.agentDid === params.agentDid &&
        active.status === 'active' &&
        active.ownerPrincipalId !== params.ownerPrincipalId
      ) {
        throw new Error('Agent DID is already linked to another owner in this tenant');
      }
    }

    const nowIso = new Date(this.nowMs()).toISOString();
    const record: LinkedAgentRecord = {
      linkId: generateId('link'),
      tenant: this.tenant,
      ownerPrincipalId: params.ownerPrincipalId,
      agentDid: params.agentDid,
      holderKeyThumbprint: params.holderKeyThumbprint,
      registryTokenCoordinate: params.registryTokenCoordinate,
      cardHashHex: params.cardHashHex,
      accountAuthorityFingerprint: params.accountAuthorityFingerprint,
      status: 'active',
      linkedAt: nowIso,
      updatedAt: nowIso,
    };
    this.linkedAgents.set(record.linkId, record);
    this.linkIdempotency.set(idemKey, record.linkId);
    return { agent: { ...record }, deduplicated: false };
  }

  unlinkAgent(linkId: string, ownerPrincipalId: string): boolean {
    const rec = this.linkedAgents.get(linkId);
    if (!rec || rec.ownerPrincipalId !== ownerPrincipalId) return false;
    rec.status = 'unlinked';
    rec.updatedAt = new Date(this.nowMs()).toISOString();
    return true;
  }

  listLinkedAgents(ownerPrincipalId: string): LinkedAgentRecord[] {
    return [...this.linkedAgents.values()]
      .filter((a) => a.ownerPrincipalId === ownerPrincipalId)
      .map((a) => ({ ...a }));
  }

  // ── Scoped Delegations, x401 Verifier & Agentic Consent Relay (AX-2B) ───

  createX401Challenge(params: {
    purpose: string;
    policyVersion: string;
    ttlMs?: number;
  }): X401Challenge {
    const now = this.nowMs();
    const challenge: X401Challenge = {
      challengeId: generateId('x401'),
      nonce: generateId('nonce'),
      audience: this.controllerOrigin,
      tenant: this.tenant,
      purpose: params.purpose,
      policyVersion: params.policyVersion,
      expiresAt: new Date(now + (params.ttlMs ?? 120_000)).toISOString(),
    };
    this.x401Challenges.set(challenge.challengeId, { challenge, consumed: false });
    return { ...challenge };
  }

  verifyX401Presentation(params: {
    challengeId: string;
    nonce: string;
    audience: string;
    agentDid: string;
    holderKeyThumbprint: string;
  }): { valid: boolean; reason?: string } {
    const stored = this.x401Challenges.get(params.challengeId);
    if (!stored) return { valid: false, reason: 'x401_challenge_not_found' };
    if (stored.consumed) return { valid: false, reason: 'x401_challenge_replayed' };
    if (this.nowMs() > Date.parse(stored.challenge.expiresAt)) {
      stored.consumed = true;
      return { valid: false, reason: 'x401_challenge_expired' };
    }
    if (stored.challenge.nonce !== params.nonce)
      return { valid: false, reason: 'x401_nonce_mismatch' };
    if (stored.challenge.audience !== params.audience)
      return { valid: false, reason: 'x401_audience_mismatch' };
    stored.consumed = true;
    return { valid: true };
  }

  issueDelegation(params: {
    principalId: string;
    trustQuality: TrustQuality;
    agentDid: string;
    holderKeyThumbprint: string;
    allowedActions: CmpDelegationAction[];
    purpose: string;
    policyVersion: string;
    accountAuthorityFingerprint: string;
    ttlMs?: number;
  }): CmpAgentDelegation {
    if (!this.flags.phase3Enabled || !this.flags.agentMutationsEnabled) {
      throw new Error('Agent delegation mutations are disabled by feature flags');
    }
    const now = this.nowMs();
    const grant: CmpAgentDelegation = {
      grantId: generateId('grant'),
      tenant: this.tenant,
      principalId: params.principalId,
      trustQuality: params.trustQuality,
      agentDid: params.agentDid,
      holderKeyThumbprint: params.holderKeyThumbprint,
      allowedActions: [...params.allowedActions],
      purpose: params.purpose,
      policyVersion: params.policyVersion,
      accountAuthorityFingerprint: params.accountAuthorityFingerprint,
      status: 'active',
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + Math.min(86_400_000, params.ttlMs ?? 3_600_000)).toISOString(),
    };
    this.grants.set(grant.grantId, grant);
    return { ...grant };
  }

  revokeDelegation(grantId: string, principalId: string): boolean {
    const grant = this.grants.get(grantId);
    if (!grant || grant.principalId !== principalId) return false;
    grant.status = 'revoked';
    return true;
  }

  async relayConsent(params: {
    grantId: string;
    choiceId: string;
    agentDid: string;
    holderKeyThumbprint: string;
    action: CmpDelegationAction;
    purpose: string;
    policyVersion: string;
    idempotencyKey: string;
    x401?: { challengeId: string; nonce: string; audience: string };
  }): Promise<
    | { ok: true; receipt: ConsentExecutionReceipt; idempotentReplay: boolean }
    | { ok: false; reason: string }
  > {
    if (!this.flags.phase3Enabled || !this.flags.agentMutationsEnabled) {
      return { ok: false, reason: 'agent_mutations_disabled' };
    }

    const idemKey = `${params.choiceId}:${params.idempotencyKey}`;
    const existingReceipt = this.receiptsByKey.get(idemKey);
    if (existingReceipt) {
      return { ok: true, receipt: { ...existingReceipt }, idempotentReplay: true };
    }

    const grant = this.grants.get(params.grantId);
    if (!grant) return { ok: false, reason: 'grant_not_found' };
    if (grant.status !== 'active') return { ok: false, reason: `grant_${grant.status}` };
    if (this.nowMs() > Date.parse(grant.expiresAt)) return { ok: false, reason: 'grant_expired' };
    if (
      grant.agentDid !== params.agentDid ||
      grant.holderKeyThumbprint !== params.holderKeyThumbprint
    ) {
      return { ok: false, reason: 'agent_holder_mismatch' };
    }
    if (!grant.allowedActions.includes(params.action)) {
      return { ok: false, reason: 'action_not_permitted' };
    }
    if (grant.purpose !== params.purpose) return { ok: false, reason: 'purpose_mismatch' };
    if (grant.policyVersion !== params.policyVersion) {
      return { ok: false, reason: 'policy_version_mismatch' };
    }

    if (this.resolveAuthorityFingerprint) {
      const liveFp = await this.resolveAuthorityFingerprint(grant.principalId, this.tenant);
      if (!liveFp || liveFp !== grant.accountAuthorityFingerprint) {
        return { ok: false, reason: 'account_authority_changed' };
      }
    }

    if (params.x401) {
      const x401Check = this.verifyX401Presentation({
        ...params.x401,
        agentDid: params.agentDid,
        holderKeyThumbprint: params.holderKeyThumbprint,
      });
      if (!x401Check.valid) return { ok: false, reason: x401Check.reason || 'x401_invalid' };
    }

    const choice = this.decisions.get(params.choiceId);
    if (!choice) return { ok: false, reason: 'consent_choice_not_found' };
    if (choice.principalId !== grant.principalId) {
      return { ok: false, reason: 'cross_principal_consent_denied' };
    }
    if (choice.purpose !== params.purpose) return { ok: false, reason: 'consent_purpose_changed' };
    if (choice.policyVersion !== params.policyVersion) {
      return { ok: false, reason: 'consent_policy_version_changed' };
    }
    if (choice.decision === 'withdrawn' && params.action !== 'withdraw-consent') {
      return { ok: false, reason: 'consent_already_withdrawn' };
    }

    const relayedDecision = params.action === 'withdraw-consent' ? 'withdrawn' : choice.decision;
    if (params.action === 'withdraw-consent') {
      choice.decision = 'withdrawn';
      choice.updatedAt = new Date(this.nowMs()).toISOString();
    }

    const receipt: ConsentExecutionReceipt = {
      receiptId: generateId('rcpt'),
      idempotencyKey: params.idempotencyKey,
      tenant: this.tenant,
      choiceId: choice.choiceId,
      grantId: grant.grantId,
      principalId: choice.principalId,
      actorAgentDid: grant.agentDid,
      controllerOrigin: this.controllerOrigin,
      action: params.action,
      purpose: choice.purpose,
      policyVersion: choice.policyVersion,
      relayedDecision,
      outboxDispatched: false,
      executedAt: new Date(this.nowMs()).toISOString(),
    };

    if (this.outboxAdapter) {
      await this.outboxAdapter.dispatch(receipt);
      receipt.outboxDispatched = true;
    }

    this.receiptsByKey.set(idemKey, receipt);
    return { ok: true, receipt: { ...receipt }, idempotentReplay: false };
  }
}
