// SPDX-License-Identifier: GPL-3.0-only
// Phase 3 (AX-2A / AX-2B / AX-2C / AX-WebSigner) portable CMP contracts.

export type TrustQuality = 'national_authority' | 'predicate_attested' | 'self_asserted';

export type OriginWalletId =
  | 'concordium-idp'
  | 'eudi-pid'
  | 'eudi-age'
  | 'google-mdl'
  | 'apple-mdl';

export interface CmpPhase3FeatureFlags {
  /** Master Phase 3 toggle (default: false — inert on fresh installs). */
  phase3Enabled: boolean;
  /** Allow scoped agent consent relay mutations (default: false). Human withdrawal stays enabled regardless. */
  agentMutationsEnabled: boolean;
  /** Allow native Concordium/wallet enrollment UI (default: false until issuer approved). */
  nativeEnrollmentEnabled: boolean;
  /** Allow CIS-8004 Agent ID register/link writes (default: false). */
  registryWriteEnabled: boolean;
  /** Allow Origin-ID multi-device / recovery UX (default: false). */
  deviceRecoveryEnabled: boolean;
}

export interface CmpCapabilityResponse {
  contractVersion: 'ao-1a-v1';
  tenant: string;
  flags: CmpPhase3FeatureFlags;
  supportedOriginWallets: OriginWalletId[];
  signerMode: 'external-wallet' | 'isolated-web-signer' | 'derived-passkey';
  humanWithdrawalAlwaysEnabled: true;
}

export interface HumanConsentDecision {
  choiceId: string;
  tenant: string;
  controllerOrigin: string;
  principalId: string;
  purpose: string;
  policyVersion: string;
  decision: 'allow' | 'deny' | 'withdrawn';
  recordedAt: string;
  updatedAt: string;
}

export interface LinkedAgentRecord {
  linkId: string;
  tenant: string;
  ownerPrincipalId: string;
  agentDid: string;
  holderKeyThumbprint: string;
  registryTokenCoordinate?: string;
  cardHashHex?: string;
  accountAuthorityFingerprint: string;
  status: 'active' | 'unlinked' | 'revoked';
  linkedAt: string;
  updatedAt: string;
}

export type CmpDelegationAction = 'relay-consent' | 'withdraw-consent' | 'request-human-approval';

export interface CmpAgentDelegation {
  grantId: string;
  tenant: string;
  principalId: string;
  trustQuality: TrustQuality;
  agentDid: string;
  holderKeyThumbprint: string;
  allowedActions: CmpDelegationAction[];
  purpose: string;
  policyVersion: string;
  accountAuthorityFingerprint: string;
  status: 'active' | 'revoked' | 'frozen';
  issuedAt: string;
  expiresAt: string;
}

export interface ConsentExecutionReceipt {
  receiptId: string;
  idempotencyKey: string;
  tenant: string;
  choiceId: string;
  grantId: string;
  principalId: string;
  actorAgentDid: string;
  controllerOrigin: string;
  action: CmpDelegationAction;
  purpose: string;
  policyVersion: string;
  relayedDecision: 'allow' | 'deny' | 'withdrawn';
  outboxDispatched: boolean;
  executedAt: string;
}

export interface X401Challenge {
  challengeId: string;
  nonce: string;
  audience: string;
  tenant: string;
  purpose: string;
  policyVersion: string;
  expiresAt: string;
}

export type AllowedWebSignerOperation =
  | 'concordium-enroll'
  | 'cis8004-mint'
  | 'derived-passkey-enroll'
  | 'derived-passkey-assert'
  | 'consent-delegate';
