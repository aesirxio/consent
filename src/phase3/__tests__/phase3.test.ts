// SPDX-License-Identifier: GPL-3.0-only

import { Phase3CmpReferenceService } from '../cmp-reference-service';
import { validateWebSignerRequest } from '../web-signer-bridge';

describe('Phase 3 Reference CMP Service & WebSigner Bridge (AX-2A/B/C)', () => {
  test('starts inert by default while keeping human consent withdrawal always enabled', async () => {
    const cmp = new Phase3CmpReferenceService({
      tenant: 'site-1',
      controllerOrigin: 'https://shop.example',
    });

    const caps = cmp.getCapabilities();
    expect(caps.flags.phase3Enabled).toBe(false);
    expect(caps.flags.agentMutationsEnabled).toBe(false);
    expect(caps.humanWithdrawalAlwaysEnabled).toBe(true);

    // No tracking before validated opt-in
    expect(cmp.isTrackingAllowed('user-1', 'analytics', 'v1')).toBe(false);

    const choice = cmp.recordHumanDecision({
      principalId: 'user-1',
      purpose: 'analytics',
      policyVersion: 'v1',
      decision: 'allow',
    });
    expect(cmp.isTrackingAllowed('user-1', 'analytics', 'v1')).toBe(true);

    // Human withdrawal works even while agent mutations are disabled
    const withdrawn = cmp.withdrawHumanDecision(choice.choiceId, 'user-1');
    expect(withdrawn?.decision).toBe('withdrawn');
    expect(cmp.isTrackingAllowed('user-1', 'analytics', 'v1')).toBe(false);
  });

  test('enforces idempotent Agent ID linking, cross-principal isolation, x401 replay, authority rotation, and idempotent outbox', async () => {
    let liveFp = 'fp-user1-v1';
    let outboxCalls = 0;

    const cmp = new Phase3CmpReferenceService({
      tenant: 'site-1',
      controllerOrigin: 'https://shop.example',
      flags: {
        phase3Enabled: true,
        agentMutationsEnabled: true,
        registryWriteEnabled: true,
      },
      resolveAuthorityFingerprint: (principal) => (principal === 'user-1' ? liveFp : 'fp-user2-v1'),
      outboxAdapter: {
        dispatch() {
          outboxCalls += 1;
        },
      },
    });

    // Idempotent link prevents duplicate entries on retry
    const link1 = cmp.linkAgent({
      idempotencyKey: 'link-1',
      ownerPrincipalId: 'user-1',
      agentDid: 'did:ccd:testnet:agent-1',
      holderKeyThumbprint: 'thumb-1',
      accountAuthorityFingerprint: liveFp,
    });
    const link2 = cmp.linkAgent({
      idempotencyKey: 'link-1',
      ownerPrincipalId: 'user-1',
      agentDid: 'did:ccd:testnet:agent-1',
      holderKeyThumbprint: 'thumb-1',
      accountAuthorityFingerprint: liveFp,
    });
    expect(link1.deduplicated).toBe(false);
    expect(link2.deduplicated).toBe(true);
    expect(link2.agent.linkId).toBe(link1.agent.linkId);

    const user1Choice = cmp.recordHumanDecision({
      principalId: 'user-1',
      purpose: 'analytics',
      policyVersion: 'v1',
      decision: 'allow',
    });
    const grant1 = cmp.issueDelegation({
      principalId: 'user-1',
      trustQuality: 'national_authority',
      agentDid: 'did:ccd:testnet:agent-1',
      holderKeyThumbprint: 'thumb-1',
      allowedActions: ['relay-consent', 'withdraw-consent'],
      purpose: 'analytics',
      policyVersion: 'v1',
      accountAuthorityFingerprint: liveFp,
    });
    const grant2 = cmp.issueDelegation({
      principalId: 'user-2',
      trustQuality: 'national_authority',
      agentDid: 'did:ccd:testnet:agent-2',
      holderKeyThumbprint: 'thumb-2',
      allowedActions: ['relay-consent'],
      purpose: 'analytics',
      policyVersion: 'v1',
      accountAuthorityFingerprint: 'fp-user2-v1',
    });

    // Cross-principal relay rejected
    const cross = await cmp.relayConsent({
      grantId: grant2.grantId,
      choiceId: user1Choice.choiceId,
      agentDid: 'did:ccd:testnet:agent-2',
      holderKeyThumbprint: 'thumb-2',
      action: 'relay-consent',
      purpose: 'analytics',
      policyVersion: 'v1',
      idempotencyKey: 'cross-1',
    });
    expect(cross.ok).toBe(false);
    if (!cross.ok) expect(cross.reason).toBe('cross_principal_consent_denied');

    // Valid x401-bound relay + idempotent retry dispatches outbox only once
    const ch = cmp.createX401Challenge({ purpose: 'analytics', policyVersion: 'v1' });
    const relay1 = await cmp.relayConsent({
      grantId: grant1.grantId,
      choiceId: user1Choice.choiceId,
      agentDid: 'did:ccd:testnet:agent-1',
      holderKeyThumbprint: 'thumb-1',
      action: 'relay-consent',
      purpose: 'analytics',
      policyVersion: 'v1',
      idempotencyKey: 'relay-idem-1',
      x401: { challengeId: ch.challengeId, nonce: ch.nonce, audience: 'https://shop.example' },
    });
    expect(relay1.ok).toBe(true);
    expect(outboxCalls).toBe(1);

    const relayRetry = await cmp.relayConsent({
      grantId: grant1.grantId,
      choiceId: user1Choice.choiceId,
      agentDid: 'did:ccd:testnet:agent-1',
      holderKeyThumbprint: 'thumb-1',
      action: 'relay-consent',
      purpose: 'analytics',
      policyVersion: 'v1',
      idempotencyKey: 'relay-idem-1',
    });
    expect(relayRetry.ok).toBe(true);
    if (relay1.ok && relayRetry.ok) {
      expect(relayRetry.idempotentReplay).toBe(true);
      expect(relayRetry.receipt.receiptId).toBe(relay1.receipt.receiptId);
    }
    expect(outboxCalls).toBe(1);

    // Replaying consumed x401 challenge with a new idempotencyKey fails
    const x401Replay = await cmp.relayConsent({
      grantId: grant1.grantId,
      choiceId: user1Choice.choiceId,
      agentDid: 'did:ccd:testnet:agent-1',
      holderKeyThumbprint: 'thumb-1',
      action: 'relay-consent',
      purpose: 'analytics',
      policyVersion: 'v1',
      idempotencyKey: 'relay-idem-2',
      x401: { challengeId: ch.challengeId, nonce: ch.nonce, audience: 'https://shop.example' },
    });
    expect(x401Replay.ok).toBe(false);
    if (!x401Replay.ok) expect(x401Replay.reason).toBe('x401_challenge_replayed');

    // Rotating accountAuthorityFingerprint immediately blocks further agent actions
    liveFp = 'fp-user1-v2-after-passkey-revoke';
    const afterRotate = await cmp.relayConsent({
      grantId: grant1.grantId,
      choiceId: user1Choice.choiceId,
      agentDid: 'did:ccd:testnet:agent-1',
      holderKeyThumbprint: 'thumb-1',
      action: 'relay-consent',
      purpose: 'analytics',
      policyVersion: 'v1',
      idempotencyKey: 'relay-idem-3',
    });
    expect(afterRotate.ok).toBe(false);
    if (!afterRotate.ok) expect(afterRotate.reason).toBe('account_authority_changed');
  });

  test('AX-WebSigner rejects unregistered origins, spoofed parentOrigin, and arbitrary signing operations', () => {
    const ok = validateWebSignerRequest(
      {
        protocol: 'aesirx-websigner-v1',
        requestId: 'req-1',
        parentOrigin: 'https://shop.example',
        tenant: 'site-1',
        operation: 'derived-passkey-enroll',
        challenge: 'ch-1',
        payload: {},
      },
      'https://shop.example',
      ['https://shop.example']
    );
    expect(ok.valid).toBe(true);

    const badOrigin = validateWebSignerRequest(
      {
        protocol: 'aesirx-websigner-v1',
        requestId: 'req-1',
        parentOrigin: 'https://evil.example',
        tenant: 'site-1',
        operation: 'derived-passkey-enroll',
        challenge: 'ch-1',
        payload: {},
      },
      'https://evil.example',
      ['https://shop.example']
    );
    expect(badOrigin.valid).toBe(false);

    const arbitrarySign = validateWebSignerRequest(
      {
        protocol: 'aesirx-websigner-v1',
        requestId: 'req-2',
        parentOrigin: 'https://shop.example',
        tenant: 'site-1',
        operation: 'sign-raw-transfer' as never,
        challenge: 'ch-2',
        payload: {},
      },
      'https://shop.example',
      ['https://shop.example']
    );
    expect(arbitrarySign.valid).toBe(false);
    if (!arbitrarySign.valid)
      expect(arbitrarySign.reason).toBe('arbitrary_signing_operation_denied');
  });
});
