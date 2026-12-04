// SPDX-License-Identifier: GPL-3.0-only
// Phase 4 (AX-4A) — ePrivacy Directive Art. 5(3), GDPR, IEEE 7012-2025 ("MyTerms"),
// and W3C GPC / CCPA opt-out compliant consent negotiation module for AesirX CMP.
// Pure browser + Node TypeScript (zero node:* imports for clean tsup browser bundling).

export type Phase4PrivacyRegime = 'eu-opt-in' | 'us-opt-out';

export type Phase4PurposeCategory =
  | 'strictly-necessary'
  | 'first-party-analytics'
  | 'personalization'
  | 'marketing-advertising'
  | 'data-sale-sharing';

export type Phase4Ieee7012AgreementId =
  | 'IEEE-7012:SD-BASE'
  | 'IEEE-7012:FIRST-PARTY-ONLY'
  | 'IEEE-7012:INTENT-PERSONALIZATION'
  | 'IEEE-7012:NO-TRACKING-PAY';

export interface Phase4NamedRecipient {
  id: string;
  name: string;
  role: 'controller' | 'first-party-processor' | 'third-party-recipient' | 'joint-controller';
  country: string;
}

export interface Phase4TerminalStorageItem {
  name: string;
  kind: 'cookie' | 'localStorage' | 'sessionStorage' | 'indexedDB' | 'sdk-beacon' | 'device-read';
  durationSeconds: number;
  strictlyNecessary: boolean;
}

export interface Phase4DisclosurePurpose {
  id: Phase4PurposeCategory;
  legalBasis: 'consent' | 'strictly-necessary' | 'opt-out-permitted';
  description: string;
  dataCollected: string[];
  terminalStorageItems: Phase4TerminalStorageItem[];
  namedRecipients: Phase4NamedRecipient[];
  retentionDays: number;
  involvesSaleOrSharing?: boolean;
  involvesCrossSiteTracking?: boolean;
}

export interface Phase4DisclosureManifest {
  schemaVersion: string;
  controllerName: string;
  controllerOrigin: string;
  controllerContact: string;
  policyVersion: string;
  policyUrl: string;
  supportedRegimes: Phase4PrivacyRegime[];
  supportedIeee7012Terms: Phase4Ieee7012AgreementId[];
  purposes: Phase4DisclosurePurpose[];
  disclosureHash: string;
  websiteIdSlot: {
    status: 'parked_pending_concordium_spec';
    note: string;
  };
}

export interface Phase4GpcSignal {
  secGpcHeader: boolean;
  navigatorGpc: boolean;
  agentAssertedGpc: boolean;
}

export interface Phase4UsOptOut {
  doNotSellOrShare: boolean;
  limitSensitivePersonalInfo: boolean;
  optOutTargetedAdvertising: boolean;
}

export interface Phase4NegotiationOffer {
  principalId: string;
  agentDid?: string;
  regime: Phase4PrivacyRegime;
  defaultAction: 'reject-all' | 'negotiate-within-bounds';
  gpc: Phase4GpcSignal;
  usOptOut: Phase4UsOptOut;
  ieee7012AcceptedTerms: Phase4Ieee7012AgreementId[];
  coarseInterests?: string[];
  expectedDisclosureHash: string;
  explicitHumanSiteOverride?: boolean;
}

export interface Phase4PurposeDecision {
  purpose: Phase4PurposeCategory;
  decision: 'allow' | 'deny' | 'opt-out' | 'pending-human-approval';
  reasonCode: string;
}

export interface Phase4NegotiationResult {
  ok: boolean;
  receiptId?: string;
  outcome: 'auto-reject' | 'auto-opt-out' | 'bounded-auto-accept' | 'escalate-to-human';
  gpcActive: boolean;
  matchedIeee7012Term: Phase4Ieee7012AgreementId | null;
  disclosureHash: string;
  purposeDecisions: Phase4PurposeDecision[];
  sharedCoarseInterests: string[];
  requiresHumanApproval: boolean;
  error?: string;
}

export interface Phase4FeatureFlags {
  phase4NegotiationEnabled: boolean;
  firstLayerUiEnabled: boolean;
}

export const DEFAULT_PHASE4_FLAGS: Readonly<Phase4FeatureFlags> = Object.freeze({
  phase4NegotiationEnabled: false,
  firstLayerUiEnabled: false,
});

const VAGUE_RECIPIENTS = [
  /^partners?$/i,
  /^third[- ]?part(y|ies)$/i,
  /^various/i,
  /^affiliates?$/i,
  /^vendors?$/i,
  /^trusted partners/i,
];

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function computeBrowserDisclosureHash(
  manifest: Omit<Phase4DisclosureManifest, 'disclosureHash'>
): string {
  const payload = JSON.stringify({
    controllerContact: manifest.controllerContact,
    controllerName: manifest.controllerName,
    controllerOrigin: manifest.controllerOrigin,
    policyUrl: manifest.policyUrl,
    policyVersion: manifest.policyVersion,
    purposes: [...manifest.purposes].sort((a, b) => a.id.localeCompare(b.id)),
    schemaVersion: manifest.schemaVersion,
    supportedIeee7012Terms: [...manifest.supportedIeee7012Terms].sort(),
    supportedRegimes: [...manifest.supportedRegimes].sort(),
  });
  return `epd53-${fnv1aHex(payload)}-${fnv1aHex(payload.split('').reverse().join(''))}`;
}

export function detectBrowserGpc(): boolean {
  if (typeof navigator !== 'undefined') {
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
    return Boolean(nav.globalPrivacyControl);
  }
  return false;
}

export function validatePhase4Manifest(manifest: Phase4DisclosureManifest): {
  valid: boolean;
  issues: string[];
} {
  const issues: string[] = [];
  if (!manifest.controllerName || manifest.controllerName.trim().length < 2) {
    issues.push('EPD53_MISSING_CONTROLLER');
  }
  if (
    !manifest.controllerOrigin ||
    !/^https:\/\/|^http:\/\/localhost/.test(manifest.controllerOrigin)
  ) {
    issues.push('EPD53_INVALID_ORIGIN');
  }
  if (!manifest.policyVersion || !manifest.policyUrl) {
    issues.push('EPD53_INVALID_POLICY_REF');
  }
  for (const p of manifest.purposes) {
    if (!p.description || p.description.trim().length < 12) {
      issues.push(`EPD53_VAGUE_PURPOSE:${p.id}`);
    }
    if (!p.dataCollected || p.dataCollected.length === 0) {
      issues.push(`EPD53_MISSING_DATA:${p.id}`);
    }
    if (
      p.id !== 'strictly-necessary' &&
      (!p.terminalStorageItems || p.terminalStorageItems.length === 0)
    ) {
      issues.push(`EPD53_MISSING_STORAGE:${p.id}`);
    }
    if (p.retentionDays <= 0 || p.retentionDays > 3650) {
      issues.push(`EPD53_INVALID_RETENTION:${p.id}`);
    }
    for (const r of p.namedRecipients) {
      if (!r.name || VAGUE_RECIPIENTS.some((re) => re.test(r.name.trim()))) {
        issues.push(`EPD53_VAGUE_RECIPIENT:${p.id}`);
      }
    }
  }
  const { disclosureHash, ...rest } = manifest;
  if (disclosureHash !== computeBrowserDisclosureHash(rest)) {
    issues.push('EPD53_DISCLOSURE_HASH_MISMATCH');
  }
  return { valid: issues.length === 0, issues };
}

export class Phase4NegotiationController {
  private readonly flags: Phase4FeatureFlags;
  private manifest: Phase4DisclosureManifest;
  private readonly activeAgreements = new Map<
    string,
    {
      principalId: string;
      disclosureHash: string;
      result: Phase4NegotiationResult;
      revoked: boolean;
    }
  >();
  private readonly onRevocation?: (event: {
    receiptId: string;
    principalId: string;
    revokedAt: number;
  }) => void;

  constructor(options: {
    manifest: Phase4DisclosureManifest;
    flags?: Partial<Phase4FeatureFlags>;
    onRevocation?: (event: { receiptId: string; principalId: string; revokedAt: number }) => void;
  }) {
    this.manifest = options.manifest;
    this.flags = { ...DEFAULT_PHASE4_FLAGS, ...options.flags };
    this.onRevocation = options.onRevocation;
  }

  getCapabilities() {
    return {
      flags: { ...this.flags },
      disclosureHash: this.manifest.disclosureHash,
      policyVersion: this.manifest.policyVersion,
      supportedIeee7012Terms: [...this.manifest.supportedIeee7012Terms],
      gpcSupported: true,
      websiteIdSlot: this.manifest.websiteIdSlot,
    };
  }

  updateManifest(next: Phase4DisclosureManifest): void {
    this.manifest = next;
  }

  negotiate(offer: Phase4NegotiationOffer): Phase4NegotiationResult {
    const gpcActive = Boolean(
      offer.gpc.secGpcHeader || offer.gpc.navigatorGpc || offer.gpc.agentAssertedGpc
    );
    if (!this.flags.phase4NegotiationEnabled) {
      return {
        ok: false,
        outcome: 'escalate-to-human',
        gpcActive,
        matchedIeee7012Term: null,
        disclosureHash: this.manifest.disclosureHash,
        purposeDecisions: [],
        sharedCoarseInterests: [],
        requiresHumanApproval: true,
        error: 'phase4_negotiation_disabled',
      };
    }

    const check = validatePhase4Manifest(this.manifest);
    if (!check.valid || offer.expectedDisclosureHash !== this.manifest.disclosureHash) {
      return {
        ok: false,
        outcome: 'escalate-to-human',
        gpcActive,
        matchedIeee7012Term: null,
        disclosureHash: this.manifest.disclosureHash,
        purposeDecisions: this.manifest.purposes.map((p) => ({
          purpose: p.id,
          decision: p.id === 'strictly-necessary' ? 'allow' : 'pending-human-approval',
          reasonCode: p.id === 'strictly-necessary' ? 'STRICTLY_NECESSARY' : 'DISCLOSURE_MISMATCH',
        })),
        sharedCoarseInterests: [],
        requiresHumanApproval: true,
        error: check.valid ? 'disclosure_hash_mismatch' : check.issues.join(','),
      };
    }

    if (offer.defaultAction === 'reject-all') {
      const res: Phase4NegotiationResult = {
        ok: true,
        receiptId: `rcpt-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
        outcome: 'auto-reject',
        gpcActive,
        matchedIeee7012Term: this.manifest.supportedIeee7012Terms.includes('IEEE-7012:SD-BASE')
          ? 'IEEE-7012:SD-BASE'
          : null,
        disclosureHash: this.manifest.disclosureHash,
        purposeDecisions: this.manifest.purposes.map((p) => ({
          purpose: p.id,
          decision: p.id === 'strictly-necessary' ? 'allow' : 'deny',
          reasonCode: p.id === 'strictly-necessary' ? 'STRICTLY_NECESSARY' : 'USER_REJECT_ALL',
        })),
        sharedCoarseInterests: [],
        requiresHumanApproval: false,
      };
      this.activeAgreements.set(res.receiptId!, {
        principalId: offer.principalId,
        disclosureHash: this.manifest.disclosureHash,
        result: res,
        revoked: false,
      });
      return res;
    }

    let matchedTerm: Phase4Ieee7012AgreementId | null = null;
    for (const t of [...offer.ieee7012AcceptedTerms].reverse()) {
      if (this.manifest.supportedIeee7012Terms.includes(t)) {
        matchedTerm = t;
        break;
      }
    }

    const decisions: Phase4PurposeDecision[] = [];
    let anyEscalation = false;
    let anyOptOut = false;
    let anyAllow = false;

    for (const purpose of this.manifest.purposes) {
      if (purpose.id === 'strictly-necessary') {
        decisions.push({
          purpose: purpose.id,
          decision: 'allow',
          reasonCode: 'STRICTLY_NECESSARY',
        });
        continue;
      }
      const blockedByGpc =
        !offer.explicitHumanSiteOverride &&
        (((gpcActive || offer.usOptOut.doNotSellOrShare) &&
          (purpose.id === 'data-sale-sharing' || Boolean(purpose.involvesSaleOrSharing))) ||
          ((gpcActive || offer.usOptOut.optOutTargetedAdvertising) &&
            (purpose.id === 'marketing-advertising' ||
              Boolean(purpose.involvesCrossSiteTracking))));
      if (blockedByGpc) {
        anyOptOut = true;
        decisions.push({
          purpose: purpose.id,
          decision: 'opt-out',
          reasonCode: 'GPC_CCPA_OPT_OUT',
        });
        continue;
      }

      const hasThirdParty = purpose.namedRecipients.some(
        (r) => r.role === 'third-party-recipient' || r.role === 'joint-controller'
      );
      const termPermits =
        !hasThirdParty &&
        !purpose.involvesCrossSiteTracking &&
        !purpose.involvesSaleOrSharing &&
        ((matchedTerm === 'IEEE-7012:FIRST-PARTY-ONLY' && purpose.id === 'first-party-analytics') ||
          (matchedTerm === 'IEEE-7012:INTENT-PERSONALIZATION' &&
            (purpose.id === 'first-party-analytics' || purpose.id === 'personalization')));

      if (termPermits) {
        anyAllow = true;
        decisions.push({
          purpose: purpose.id,
          decision: 'allow',
          reasonCode: `IEEE7012:${matchedTerm}`,
        });
      } else {
        anyEscalation = true;
        decisions.push({
          purpose: purpose.id,
          decision: 'pending-human-approval',
          reasonCode: 'EPD53_HUMAN_APPROVAL_REQUIRED',
        });
      }
    }

    const outcome = anyEscalation
      ? 'escalate-to-human'
      : anyAllow
        ? 'bounded-auto-accept'
        : anyOptOut
          ? 'auto-opt-out'
          : 'auto-reject';

    const sharedCoarseInterests =
      !anyEscalation && matchedTerm === 'IEEE-7012:INTENT-PERSONALIZATION' && offer.coarseInterests
        ? offer.coarseInterests.slice(0, 5)
        : [];

    const result: Phase4NegotiationResult = {
      ok: true,
      receiptId: `rcpt-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
      outcome,
      gpcActive,
      matchedIeee7012Term: matchedTerm,
      disclosureHash: this.manifest.disclosureHash,
      purposeDecisions: decisions,
      sharedCoarseInterests,
      requiresHumanApproval: anyEscalation,
    };

    if (!anyEscalation) {
      this.activeAgreements.set(result.receiptId!, {
        principalId: offer.principalId,
        disclosureHash: this.manifest.disclosureHash,
        result,
        revoked: false,
      });
    }
    return result;
  }

  isPurposeAllowed(principalId: string, purpose: Phase4PurposeCategory): boolean {
    if (purpose === 'strictly-necessary') return true;
    for (const rec of this.activeAgreements.values()) {
      if (rec.revoked) continue;
      if (rec.principalId !== principalId) continue;
      if (rec.disclosureHash !== this.manifest.disclosureHash) continue;
      const d = rec.result.purposeDecisions.find((item) => item.purpose === purpose);
      if (d?.decision === 'allow') return true;
    }
    return false;
  }

  withdraw(receiptId: string, principalId: string): boolean {
    const rec = this.activeAgreements.get(receiptId);
    if (!rec || rec.principalId !== principalId) return false;
    if (!rec.revoked) {
      rec.revoked = true;
      this.onRevocation?.({ receiptId, principalId, revokedAt: Math.floor(Date.now() / 1000) });
    }
    return true;
  }
}
