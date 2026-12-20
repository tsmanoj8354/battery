import React, { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ImagePlus, Play } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useStation } from '../context/StationContext';
import type { InspectionResponse } from '../types/battguard';
import {
  EmptyDataPanel,
  ErrorStatePanel,
  LoadingStatePanel,
  ServiceStateNotice,
} from '../components/ServiceState';

export const ModelEvaluationPage: React.FC = () => {
  const { backendOnline, batterySerial, stationCode } = useStation();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [testResult, setTestResult] = useState<InspectionResponse | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: api.listModels,
    enabled: backendOnline,
    retry: false,
  });

  const activeModel =
    modelsQuery.data?.find((m) => m.id === selectedModelId) ??
    modelsQuery.data?.find((m) => m.deployment_status === 'active') ??
    modelsQuery.data?.[0];

  const evalMutation = useMutation({
    mutationFn: api.evaluateModel,
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ['models'] });
    },
    onError: (err) => setError(parseApiError(err).message),
  });

  const handleTestImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPreviewUrl(URL.createObjectURL(file));
    if (!backendOnline) {
      setError('Backend offline. Connect FastAPI to execute real model inference.');
      return;
    }
    try {
      setError(null);
      const form = new FormData();
      form.append('file', file);
      form.append('battery_serial', batterySerial || 'EVAL-TEST');
      form.append('station_code', stationCode);
      const res = await api.inspectImage(form);
      setTestResult(res);
    } catch (err) {
      setError(parseApiError(err).message);
      setTestResult(null);
    }
    e.target.value = '';
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold text-slate-100">Model Evaluation</h2>
          <p className="text-xs text-slate-400 mt-1">
            Displays real holdout test-split metrics stored in PostgreSQL and executes real image predictions via the inference API.
          </p>
        </div>
        {modelsQuery.data && modelsQuery.data.length > 0 && (
          <div className="flex items-center gap-2">
            <select
              value={activeModel?.id ?? ''}
              onChange={(e) => setSelectedModelId(e.target.value)}
              className="px-3 py-1.5 text-xs font-mono bg-[#0D1422] border border-[#253554] rounded text-slate-100"
            >
              {modelsQuery.data.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.model_name} ({m.version})
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!activeModel || evalMutation.isPending}
              onClick={() => activeModel && evalMutation.mutate(activeModel.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded"
            >
              <Play className="w-3.5 h-3.5" />
              Run Evaluation
            </button>
          </div>
        )}
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Real evaluation metrics, confusion matrices, and image inference testing require the FastAPI backend with Ultralytics YOLO and a test dataset."
          onRetry={() => void modelsQuery.refetch()}
        />
      )}

      {backendOnline && modelsQuery.isLoading && <LoadingStatePanel label="Loading trained models for evaluation..." />}

      {backendOnline && modelsQuery.isError && (
        <ErrorStatePanel message={parseApiError(modelsQuery.error).message} onRetry={() => void modelsQuery.refetch()} />
      )}

      {error && (
        <div className="px-4 py-2.5 rounded bg-red-500/10 border border-red-500/35 text-xs text-red-300">{error}</div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          ['Precision', activeModel?.precision != null ? `${(activeModel.precision * 100).toFixed(2)}%` : '—'],
          ['Recall', activeModel?.recall != null ? `${(activeModel.recall * 100).toFixed(2)}%` : '—'],
          ['F1 Score', activeModel?.f1_score != null ? `${(activeModel.f1_score * 100).toFixed(2)}%` : '—'],
          ['mAP50', activeModel?.map50 != null ? `${(activeModel.map50 * 100).toFixed(2)}%` : '—'],
          ['mAP50-95', activeModel?.map50_95 != null ? `${(activeModel.map50_95 * 100).toFixed(2)}%` : '—'],
        ].map(([label, val]) => (
          <div key={label} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4">
            <div className="text-xs text-slate-400">{label}</div>
            <div className="font-mono tabular-nums text-xl font-semibold text-cyan-300 mt-1">{val}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-100 mb-3">Per-Class AP50 Performance</h3>
          {activeModel?.per_class_metrics && activeModel.per_class_metrics.length > 0 ? (
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={activeModel.per_class_metrics} layout="vertical" margin={{ left: 32 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#18243B" />
                  <XAxis type="number" domain={[0, 1]} stroke="#64748B" tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="class_name" stroke="#94A3B8" tick={{ fontSize: 11 }} width={110} />
                  <Tooltip contentStyle={{ backgroundColor: '#0D1422', borderColor: '#253554', fontSize: '12px' }} />
                  <Bar dataKey="ap50" name="AP50" fill="#06B6D4" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyDataPanel
              message="Run evaluation on a trained model version to store per-class metrics and confusion matrix data."
            />
          )}
        </div>

        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#1E2B45] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">Single Image Prediction Test</h3>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              Test Image
            </button>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/jpg" className="hidden" onChange={(e) => void handleTestImage(e)} />
          </div>
          <div className="relative aspect-video bg-[#060911] flex items-center justify-center">
            {previewUrl ? (
              <img src={previewUrl} alt="Evaluation test preview" className="w-full h-full object-contain" />
            ) : (
              <span className="text-xs text-slate-500">Upload an image to query the active backend model.</span>
            )}
            {testResult && (
              <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none">
                {testResult.detections.map((d, i) => {
                  const [x1, y1, x2, y2] = d.bbox_xyxy;
                  return (
                    <rect key={i} x={x1 * 1000} y={y1 * 1000} width={(x2 - x1) * 1000} height={(y2 - y1) * 1000} fill="none" stroke="#06B6D4" strokeWidth={3} />
                  );
                })}
              </svg>
            )}
          </div>
          {testResult && (
            <div className="p-3 border-t border-[#1E2B45] text-xs font-mono text-slate-300 flex justify-between">
              <span>Detections: {testResult.detections.length}</span>
              <span>Time: {testResult.inference_ms.toFixed(1)} ms</span>
              <span>Status: {testResult.overall_status}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
