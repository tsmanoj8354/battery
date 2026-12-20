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

export const ModelManagementPage: React.FC = () => {
  const { backendOnline } = useStation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: api.listModels,
    enabled: backendOnline,
    retry: false,
  });

  const exportMut = useMutation({
    mutationFn: api.exportModelOnnx,
    onSuccess: (m) => {
      setFeedback({ tone: 'ok', text: `Exported & validated ONNX artifact for ${m.version}: ${m.onnx_path}` });
      void qc.invalidateQueries({ queryKey: ['models'] });
    },
    onError: (err) => setFeedback({ tone: 'err', text: parseApiError(err).message }),
  });

  const activateMut = useMutation({
    mutationFn: api.activateModel,
    onSuccess: (m) => {
      setFeedback({ tone: 'ok', text: `Activated model ${m.version} after ONNX verification.` });
      void qc.invalidateQueries({ queryKey: ['models'] });
      void qc.invalidateQueries({ queryKey: ['system-ready'] });
    },
    onError: (err) => setFeedback({ tone: 'err', text: parseApiError(err).message }),
  });

  const rollbackMut = useMutation({
    mutationFn: api.rollbackModel,
    onSuccess: (m) => {
      setFeedback({ tone: 'ok', text: `Rolled back active model to ${m.version}.` });
      void qc.invalidateQueries({ queryKey: ['models'] });
    },
    onError: (err) => setFeedback({ tone: 'err', text: parseApiError(err).message }),
  });

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-semibold text-slate-100">Model Management & ONNX</h2>
        <p className="text-xs text-slate-400 mt-1">
          Registry backed by PostgreSQL & persistent model artifacts. Deployment activates only after ONNX Runtime verifies valid CPU inference outputs.
        </p>
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Connect the FastAPI backend to export weights to ONNX, validate inference outputs, activate models, or roll back deployments."
          onRetry={() => void modelsQuery.refetch()}
        />
      )}

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded border text-xs ${
            feedback.tone === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
              : 'bg-red-500/10 border-red-500/35 text-red-300'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {backendOnline && modelsQuery.isLoading && <LoadingStatePanel label="Loading model registry..." />}

      {backendOnline && modelsQuery.isError && (
        <ErrorStatePanel message={parseApiError(modelsQuery.error).message} onRetry={() => void modelsQuery.refetch()} />
      )}

      {backendOnline && !modelsQuery.isLoading && !modelsQuery.isError && (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          {modelsQuery.data && modelsQuery.data.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0A101D] text-slate-400 border-b border-[#1E2B45]">
                  <tr>
                    <th className="py-3 px-4">Model / Version</th>
                    <th className="py-3 px-4">Dataset</th>
                    <th className="py-3 px-4 text-right">mAP50</th>
                    <th className="py-3 px-4">ONNX Verified</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#162035]">
                  {modelsQuery.data.map((m) => (
                    <tr key={m.id} className="hover:bg-[#121B2D]">
                      <td className="py-3 px-4 font-mono text-slate-100">
                        <div>{m.model_name} · {m.version}</div>
                        <div className="text-[10px] text-slate-500">{m.architecture}</div>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-400">{m.dataset_version}</td>
                      <td className="py-3 px-4 font-mono tabular-nums text-right text-cyan-300">
                        {m.map50 != null ? `${(m.map50 * 100).toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-3 px-4">
                        <StatusLabel tone={m.onnx_validated ? 'green' : 'amber'} label={m.onnx_validated ? 'Validated' : 'Pending'} />
                      </td>
                      <td className="py-3 px-4">
                        <StatusLabel
                          tone={m.deployment_status === 'active' ? 'green' : m.deployment_status === 'failed' ? 'red' : 'slate'}
                          label={m.deployment_status}
                        />
                      </td>
                      <td className="py-3 px-4 flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          disabled={!can('models:manage') || exportMut.isPending}
                          onClick={() => exportMut.mutate(m.id)}
                          className="px-2 py-1 text-[11px] bg-[#121B2D] border border-[#253554] text-amber-300 rounded disabled:opacity-40"
                        >
                          Export ONNX
                        </button>
                        {m.deployment_status !== 'active' && (
                          <button
                            type="button"
                            disabled={!can('models:manage') || activateMut.isPending}
                            onClick={() => activateMut.mutate(m.id)}
                            className="px-2 py-1 text-[11px] bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 rounded disabled:opacity-40"
                          >
                            Activate
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!can('models:manage') || rollbackMut.isPending}
                          onClick={() => rollbackMut.mutate(m.id)}
                          className="px-2 py-1 text-[11px] bg-[#121B2D] border border-[#253554] text-slate-300 rounded disabled:opacity-40"
                        >
                          Rollback
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyDataPanel
              message="Complete a real YOLO training job to populate model versions for evaluation, ONNX export, and activation."
            />
          )}
        </div>
      )}
    </div>
  );
};
