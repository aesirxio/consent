// SPDX-License-Identifier: GPL-3.0-only
// Phase 4 (AX-4B) — Opt-in First-Layer CMP Panel Component.
// Displays ePD 5(3) disclosure summary, active GPC/CCPA signal, multi-wallet Verify & Access,
// agent-aware IEEE 7012 controls, coarse interest toggle, and reserved Concordium Website ID slot.
// Inert unless explicitly mounted by the host application; equal visual weight for Reject & Accept.

import React, { useState } from 'react';
import {
  detectBrowserGpc,
  type Phase4DisclosureManifest,
  type Phase4PurposeCategory,
} from './negotiation';

export interface FirstLayerCmpPanelProps {
  enabled?: boolean;
  manifest: Phase4DisclosureManifest;
  supportedWallets?: string[];
  onRejectAll: () => void;
  onSavePreferences: (
    selectedPurposes: Phase4PurposeCategory[],
    shareCoarseInterests: boolean
  ) => void;
  onSelectWallet?: (walletId: string) => void;
}

export const FirstLayerCmpPanel: React.FC<FirstLayerCmpPanelProps> = ({
  enabled = false,
  manifest,
  supportedWallets = ['concordium-id', 'eudi-wallet', 'google-wallet', 'derived-passkey'],
  onRejectAll,
  onSavePreferences,
  onSelectWallet,
}) => {
  const [selected, setSelected] = useState<Record<string, boolean>>({
    'strictly-necessary': true,
  });
  const [shareInterests, setShareInterests] = useState(false);

  if (!enabled) {
    return null;
  }

  const gpcActive = detectBrowserGpc();

  const togglePurpose = (id: Phase4PurposeCategory) => {
    if (id === 'strictly-necessary') return;
    setSelected((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleSave = () => {
    const allowed = manifest.purposes
      .filter((p) => p.id === 'strictly-necessary' || selected[p.id])
      .map((p) => p.id);
    onSavePreferences(allowed, shareInterests);
  };

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-label="Tracking, Privacy and Access Preferences"
      style={{
        border: '1px solid #2b3548',
        borderRadius: 12,
        padding: 20,
        maxWidth: 640,
        background: '#0f172a',
        color: '#f8fafc',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 12,
        }}
      >
        <div>
          <strong style={{ fontSize: 16 }}>{manifest.controllerName}</strong>
          <div style={{ fontSize: 12, opacity: 0.8 }}>
            Policy {manifest.policyVersion} · Disclosure hash {manifest.disclosureHash.slice(0, 14)}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {gpcActive && (
            <span
              role="status"
              style={{ fontSize: 11, padding: '4px 8px', borderRadius: 999, background: '#065f46' }}
            >
              GPC Active
            </span>
          )}
          <span
            title="Reserved for official Concordium Website ID integration"
            style={{ fontSize: 11, padding: '4px 8px', borderRadius: 999, background: '#334155' }}
          >
            Website ID: Pending Concordium Spec
          </span>
        </div>
      </header>

      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
          Specific Purposes (ePrivacy Art. 5(3) &amp; GDPR)
        </div>
        {manifest.purposes.map((p) => (
          <label
            key={p.id}
            style={{
              display: 'block',
              padding: 8,
              marginBottom: 6,
              borderRadius: 8,
              background: '#1e293b',
              fontSize: 12,
            }}
          >
            <input
              type="checkbox"
              checked={p.id === 'strictly-necessary' ? true : Boolean(selected[p.id])}
              disabled={p.id === 'strictly-necessary'}
              onChange={() => togglePurpose(p.id)}
              style={{ marginRight: 8 }}
            />
            <strong>{p.id}</strong> — {p.description} (Retention: {p.retentionDays}d, Recipients:{' '}
            {p.namedRecipients.length === 0
              ? 'First-party only'
              : p.namedRecipients.map((r) => `${r.name} (${r.country})`).join(', ')}
            )
          </label>
        ))}
      </div>

      <label style={{ display: 'block', fontSize: 12, marginBottom: 14 }}>
        <input
          type="checkbox"
          checked={shareInterests}
          onChange={(e) => setShareInterests(e.target.checked)}
          style={{ marginRight: 8 }}
        />
        Share non-tracking coarse interest categories under IEEE 7012 (optional)
      </label>

      {onSelectWallet && supportedWallets.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
            Verify &amp; Access (Zero-Knowledge / Derived Passkey)
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {supportedWallets.map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => onSelectWallet(w)}
                style={{
                  fontSize: 12,
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid #475569',
                  background: '#1e293b',
                  color: '#f8fafc',
                  cursor: 'pointer',
                }}
              >
                {w}
              </button>
            ))}
          </div>
        </div>
      )}

      <footer style={{ display: 'flex', gap: 10 }}>
        <button
          type="button"
          onClick={onRejectAll}
          style={{
            flex: 1,
            padding: '10px 14px',
            borderRadius: 8,
            border: '1px solid #94a3b8',
            background: '#1e293b',
            color: '#f8fafc',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Reject All
        </button>
        <button
          type="button"
          onClick={handleSave}
          style={{
            flex: 1,
            padding: '10px 14px',
            borderRadius: 8,
            border: '1px solid #38bdf8',
            background: '#0284c7',
            color: '#ffffff',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Save Preferences
        </button>
      </footer>
    </section>
  );
};
