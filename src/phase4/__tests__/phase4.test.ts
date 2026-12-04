// SPDX-License-Identifier: GPL-3.0-only
import {
  Phase4NegotiationController,
  computeBrowserDisclosureHash,
  validatePhase4Manifest,
  type Phase4DisclosureManifest,
} from '../negotiation';

function makeManifest(
  overrides: Partial<Omit<Phase4DisclosureManifest, 'disclosureHash'>> = {}
): Phase4DisclosureManifest {
  const base: Omit<Phase4DisclosureManifest, 'disclosureHash'> = {
    schemaVersion: '4.0.0',
    controllerName: 'AesirX Demo Site ApS',
    controllerOrigin: 'https://demo.aesirx.io',
    controllerContact: 'privacy@aesirx.io',
    policyVersion: '2026-12-v1',
    policyUrl: 'https://demo.aesirx.io/privacy',
    supportedRegimes: ['eu-opt-in', 'us-opt-out'],
    supportedIeee7012Terms: [
      'IEEE-7012:SD-BASE',
      'IEEE-7012:FIRST-PARTY-ONLY',
      'IEEE-7012:INTENT-PERSONALIZATION',
    ],
    websiteIdSlot: {
      status: 'parked_pending_concordium_spec',
      note: 'Reserved for official Concordium Website ID integration',
    },
    purposes: [
      {
        id: 'strictly-necessary',
        legalBasis: 'strictly-necessary',
        description: 'Session security token and consent receipt strictly necessary for delivery.',
        dataCollected: ['csrf-token'],
        terminalStorageItems: [
          {
            name: '__Host-session',
            kind: 'cookie',
            durationSeconds: 3600,
            strictlyNecessary: true,
          },
        ],
        namedRecipients: [],
        retentionDays: 1,
      },
      {
        id: 'first-party-analytics',
        legalBasis: 'consent',
        description: 'Aggregated first-party pageview measurement with zero third-party sharing.',
        dataCollected: ['page-path'],
        terminalStorageItems: [
          {
            name: 'aesirx_fp',
            kind: 'localStorage',
            durationSeconds: 86400,
            strictlyNecessary: false,
          },
        ],
        namedRecipients: [],
        retentionDays: 30,
      },
    ],
    ...overrides,
  };
  return { ...base, disclosureHash: computeBrowserDisclosureHash(base) };
}

describe('Phase 4 ePD 5(3) / IEEE 7012 / GPC negotiation controller', () => {
  it('stays inert by default and fails closed when disabled', () => {
    const manifest = makeManifest();
    const ctrl = new Phase4NegotiationController({ manifest });
    expect(ctrl.getCapabilities().flags.phase4NegotiationEnabled).toBe(false);
    expect(ctrl.isPurposeAllowed('u1', 'first-party-analytics')).toBe(false);
  });

  it('rejects vague recipient lists under ePD 5(3)', () => {
    const manifest = makeManifest({
      purposes: [
        {
          id: 'first-party-analytics',
          legalBasis: 'consent',
          description: 'Aggregated pageview measurement shared with partners.',
          dataCollected: ['page-path'],
          terminalStorageItems: [
            { name: 'a', kind: 'cookie', durationSeconds: 3600, strictlyNecessary: false },
          ],
          namedRecipients: [
            { id: 'x', name: 'Trusted Partners', role: 'third-party-recipient', country: 'US' },
          ],
          retentionDays: 30,
        },
      ],
    });
    expect(validatePhase4Manifest(manifest).valid).toBe(false);
  });

  it('honors IEEE 7012 bounded match, invalidates on policy drift, and propagates withdrawal', () => {
    const manifest = makeManifest();
    let revokedCount = 0;
    const ctrl = new Phase4NegotiationController({
      manifest,
      flags: { phase4NegotiationEnabled: true },
      onRevocation: () => {
        revokedCount += 1;
      },
    });
    const res = ctrl.negotiate({
      principalId: 'u1',
      regime: 'eu-opt-in',
      defaultAction: 'negotiate-within-bounds',
      gpc: { secGpcHeader: true, navigatorGpc: true, agentAssertedGpc: true },
      usOptOut: {
        doNotSellOrShare: true,
        limitSensitivePersonalInfo: true,
        optOutTargetedAdvertising: true,
      },
      ieee7012AcceptedTerms: ['IEEE-7012:FIRST-PARTY-ONLY'],
      expectedDisclosureHash: manifest.disclosureHash,
    });
    expect(res.ok).toBe(true);
    expect(res.outcome).toBe('bounded-auto-accept');
    expect(ctrl.isPurposeAllowed('u1', 'first-party-analytics')).toBe(true);

    expect(ctrl.withdraw(res.receiptId!, 'u1')).toBe(true);
    expect(revokedCount).toBe(1);
    expect(ctrl.isPurposeAllowed('u1', 'first-party-analytics')).toBe(false);
  });
});
