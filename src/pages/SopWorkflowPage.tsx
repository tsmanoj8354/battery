import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, parseApiError } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import {
  EmptyDataPanel,
  ErrorStatePanel,
  LoadingStatePanel,
  ServiceStateNotice,
  StatusLabel,
} from '../components/ServiceState';

export const SopWorkflowPage: React.FC = () => {
  const { backendOnline, batterySerial } = useStation();
  const { can } = useAuth();
  const qc = useQueryClient();

  const [overrideStep, setOverrideStep] = useState<number | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const sopQuery = useQuery({
    queryKey: ['sops'],
    queryFn: api.listSops,
    enabled: backendOnline,
    retry: false,
  });

  const activeSopId = sopQuery.data?.find((s) => s.is_active)?.id ?? sopQuery.data?.[0]?.id;

  const sopDetailQuery = useQuery({
    queryKey: ['sop-detail', activeSopId, batterySerial],
    queryFn: () => api.getSop(activeSopId!, batterySerial.trim() || undefined),
    enabled: backendOnline && Boolean(activeSopId),
    retry: false,
  });

  const activeSop = sopDetailQuery.data ?? sopQuery.data?.find((s) => s.is_active) ?? sopQuery.data?.[0];

  const verifyMutation = useMutation({
    mutationFn: api.verifySopStep,
    onSuccess: () => {
      setError(null);
      setOverrideStep(null);
      setOverrideReason('');
      void qc.invalidateQueries({ queryKey: ['sops'] });
    },
    onError: (err) => setError(parseApiError(err).message),
  });

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-semibold text-slate-100">SOP Workflow State Machine</h2>
        <p className="text-xs text-slate-400 mt-1">
          Enforces version-controlled assembly sequence interlocks, polarity/missing-component blocks, and authorized exception logging on the server.
        </p>
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="SOP definitions and step interlock evaluations are served from PostgreSQL via GET /api/sop and POST /api/sop/verify-step."
          onRetry={() => void sopQuery.refetch()}
        />
      )}

      {backendOnline && sopQuery.isLoading && <LoadingStatePanel label="Loading SOP workflow definitions..." />}

      {backendOnline && sopQuery.isError && (
        <ErrorStatePanel message={parseApiError(sopQuery.error).message} onRetry={() => void sopQuery.refetch()} />
      )}

      {error && (
        <div className="px-4 py-2.5 rounded bg-red-500/10 border border-red-500/35 text-xs text-red-300">{error}</div>
      )}

      {backendOnline && !sopQuery.isLoading && !sopQuery.isError && activeSop ? (
        <div className="space-y-3">
          <div className="text-xs text-slate-400 font-mono">
            Active SOP: {activeSop.code} · {activeSop.version} — {activeSop.title}
          </div>
          {activeSop.steps.map((step) => (
            <div key={step.id} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 flex flex-col md:flex-row md:items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-cyan-400">Step {step.step_number}</span>
                  <h3 className="text-sm font-semibold text-slate-100">{step.title}</h3>
                  <span className="text-xs text-slate-500">· {step.expected_component}</span>
                </div>
                <p className="text-xs text-slate-400">{step.description}</p>
                <div className="text-[11px] font-mono text-slate-500">
                  Target angle: {step.expected_angle_deg}° ± {step.angle_tolerance_deg}° · Min conf: {(step.min_confidence * 100).toFixed(0)}%
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <StatusLabel
                  tone={step.status === 'verified' ? 'green' : step.status === 'failed' ? 'red' : step.status === 'hold' ? 'amber' : 'slate'}
                  label={step.status ?? 'pending'}
                />
                {can('sop:override') && (
                  <button
                    type="button"
                    onClick={() => setOverrideStep(step.step_number)}
                    className="px-2.5 py-1 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/35 rounded"
                  >
                    Approve Exception
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        backendOnline &&
        !sopQuery.isLoading &&
        !sopQuery.isError && (
          <EmptyDataPanel
            message="Seed or import a version-controlled SOP configuration into PostgreSQL to activate sequence interlocks."
          />
        )
      )}

      {overrideStep !== null && activeSop && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70">
          <div className="w-full max-w-md bg-[#0D1422] border border-[#253554] rounded-lg p-5 space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-slate-100">Approve Exception — Step {overrideStep}</h3>
            <textarea
              rows={3}
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="Document mandatory engineering justification..."
              className="w-full p-2.5 bg-[#0A101D] border border-[#253554] rounded text-slate-100"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOverrideStep(null)} className="px-3 py-1.5 bg-[#121B2D] border border-[#253554] rounded text-slate-300">Cancel</button>
              <button
                type="button"
                disabled={!overrideReason.trim() || !batterySerial.trim() || verifyMutation.isPending}
                onClick={() =>
                  verifyMutation.mutate({
                    sop_id: activeSop.id,
                    step_number: overrideStep,
                    battery_serial: batterySerial.trim(),
                    override_reason: overrideReason.trim(),
                  })
                }
                className="px-3 py-1.5 bg-amber-400 text-slate-950 font-semibold rounded disabled:opacity-40"
              >
                Submit Audit Override
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
