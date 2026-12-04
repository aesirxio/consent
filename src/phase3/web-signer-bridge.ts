// SPDX-License-Identifier: GPL-3.0-only
// Bounded origin-isolated browser signer bridge (AX-WebSigner · 3.1.3) and
// Phase 3 Verifier Facade client for Origin Wallets & Derived Passkeys.

import type { AllowedWebSignerOperation, OriginWalletId } from './contracts';

const ALLOWED_SIGNER_OPERATIONS: ReadonlySet<AllowedWebSignerOperation> = new Set([
  'concordium-enroll',
  'cis8004-mint',
  'derived-passkey-enroll',
  'derived-passkey-assert',
  'consent-delegate',
]);

export interface WebSignerRequestEnvelope {
  protocol: 'aesirx-websigner-v1';
  requestId: string;
  parentOrigin: string;
  tenant: string;
  operation: AllowedWebSignerOperation;
  challenge: string;
  payload: Record<string, unknown>;
}

export interface WebSignerResponseEnvelope {
  protocol: 'aesirx-websigner-v1';
  requestId: string;
  signerOrigin: string;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

/**
 * Validates an incoming message on the isolated signer origin. Rejects
 * unregistered parent origins, arbitrary/unlisted signing operations (such as
 * an agent requesting raw arbitrary transaction signing), and missing challenges.
 */
export function validateWebSignerRequest(
  message: unknown,
  eventOrigin: string,
  allowedParentOrigins: readonly string[]
): { valid: true; envelope: WebSignerRequestEnvelope } | { valid: false; reason: string } {
  if (!allowedParentOrigins.includes(eventOrigin)) {
    return { valid: false, reason: 'unregistered_parent_origin' };
  }
  if (!message || typeof message !== 'object') {
    return { valid: false, reason: 'malformed_signer_message' };
  }
  const env = message as Partial<WebSignerRequestEnvelope>;
  if (env.protocol !== 'aesirx-websigner-v1') {
    return { valid: false, reason: 'unsupported_signer_protocol' };
  }
  if (env.parentOrigin !== eventOrigin) {
    return { valid: false, reason: 'parent_origin_spoof_detected' };
  }
  if (!env.requestId || !env.tenant || !env.challenge) {
    return { valid: false, reason: 'missing_request_binding_fields' };
  }
  if (
    !env.operation ||
    !ALLOWED_SIGNER_OPERATIONS.has(env.operation as AllowedWebSignerOperation)
  ) {
    return { valid: false, reason: 'arbitrary_signing_operation_denied' };
  }
  return { valid: true, envelope: env as WebSignerRequestEnvelope };
}

/**
 * Client helper connecting AesirX Consent to the Phase 3 Verifier Facade
 * (`/v2/phase3/*` on `verify-zkp-concordium`). Existing legacy Google Wallet
 * calls in `walletVerify.ts` stay untouched for backwards compatibility.
 */
export function createPhase3VerifierClient(options: {
  verifierBaseUrl: string;
  tenant: string;
  fetchImpl?: typeof fetch;
}) {
  const base = options.verifierBaseUrl.replace(/\/$/, '');
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  return {
    async getCapabilities() {
      const res = await fetchFn(`${base}/v2/phase3/capabilities`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`Verifier capabilities HTTP ${res.status}`);
      return res.json();
    },

    async startOriginPresentation(params: {
      walletId: OriginWalletId;
      origin: string;
      purpose: string;
      policyVersion?: string;
      requestedPredicates?: string[];
    }) {
      const res = await fetchFn(`${base}/v2/phase3/presentations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-aesirx-tenant': options.tenant },
        body: JSON.stringify({
          walletId: params.walletId,
          origin: params.origin,
          tenant: options.tenant,
          purpose: params.purpose,
          policyVersion: params.policyVersion ?? '1.0',
          requestedPredicates: params.requestedPredicates ?? [],
        }),
      });
      if (!res.ok) throw new Error(`Start presentation HTTP ${res.status}`);
      return res.json();
    },

    async beginDerivedPasskeyEnrollment(params: {
      originSessionId: string;
      origin: string;
      rpId: string;
      deviceLabel?: string;
    }) {
      const res = await fetchFn(`${base}/v2/phase3/derived-passkeys/enroll/begin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-aesirx-tenant': options.tenant },
        body: JSON.stringify({ ...params, tenant: options.tenant }),
      });
      if (!res.ok) throw new Error(`Begin derived passkey HTTP ${res.status}`);
      return res.json();
    },
  };
}
