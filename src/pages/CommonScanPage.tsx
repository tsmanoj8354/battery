import React, { useState } from 'react';
import { CheckCircle2, Loader2, Save, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import { api, parseApiError } from '../services/api';
import { GroqVisionInspector } from '../components/GroqVisionInspector';
import { ServiceStateNotice } from '../components/ServiceState';

export const CommonScanPage: React.FC = () => {
  const { user, pendingGuestScan, setPendingGuestScan } = useAuth();
  const { backendOnline, healthLoading, backendError, refetchHealth } = useStation();

  const [claimSerial, setClaimSerial] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimSuccess, setClaimSuccess] = useState<string | null>(null);

  const handleClaimGuestScan = async () => {
    if (!pendingGuestScan) return;
    setClaimError(null);
    setClaiming(true);
    try {
      const saved = await api.claimGuestScan({
        guest_claim_token: pendingGuestScan.guest_claim_token,
        battery_serial: claimSerial.trim() || pendingGuestScan.battery_serial || undefined,
        confirm_save: true,
      });
      setPendingGuestScan(null);
      setClaimSuccess(`Saved as report ${saved.report_number}.`);
    } catch (err) {
      setClaimError(parseApiError(err).message);
    } finally {
      setClaiming(false);
    }
  };

  const handleDiscardGuestScan = async () => {
    const tokenToDelete = pendingGuestScan?.guest_claim_token;
    setPendingGuestScan(null);
    setClaimError(null);
    if (tokenToDelete) {
      try {
        await api.publicDiscard(tokenToDelete);
      } catch {
        // Ignore cleanup errors
      }
    }
  };

  return (
    <div className={user ? 'space-y-6' : 'max-w-[1440px] mx-auto px-4 sm:px-6 py-8 space-y-6'}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Upload &amp; Scan</h1>
          <p className="text-xs text-slate-400 mt-1">
            {user
              ? 'Manual image inspection with zoomable bounding-box overlays, annotated PNG export, and Neon PostgreSQL archival.'
              : 'Upload a battery photograph for Groq Vision AI component detection, visual overlays, and PDF report export.'}
          </p>
        </div>
      </div>

      {user && pendingGuestScan && (
        <div className="bg-cyan-950/25 border border-cyan-500/40 rounded-lg p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-cyan-200">
            <Save className="w-4 h-4 text-cyan-400" />
            Save Unsaved Scan?
          </div>
          <p className="text-xs text-slate-300">
            Result: {pendingGuestScan.overall_status} ({pendingGuestScan.detections.length} detections). Confirm below to save this inspection to your account.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[200px]">
              <input
                type="text"
                placeholder={pendingGuestScan.battery_serial ?? 'Battery Serial (optional)'}
                value={claimSerial}
                onChange={(e) => setClaimSerial(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>
            <button
              type="button"
              disabled={claiming}
              onClick={() => void handleClaimGuestScan()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 rounded-md"
            >
              {claiming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              Save to Account
            </button>
            <button
              type="button"
              onClick={() => void handleDiscardGuestScan()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-[#121B2D] border border-[#253554] rounded-md"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Discard
            </button>
          </div>
          {claimError && <p className="text-xs text-red-400">{claimError}</p>}
        </div>
      )}

      {claimSuccess && (
        <div className="p-3 rounded-md bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{claimSuccess}</span>
        </div>
      )}

      {!healthLoading && !backendOnline && (
        <ServiceStateNotice
          title="Backend Unavailable"
          description={backendError || 'Unable to reach the Node.js backend service.'}
          onRetry={refetchHealth}
        />
      )}

      <GroqVisionInspector />
    </div>
  );
};
