import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Play, Square } from 'lucide-react';
import { api, getAccessToken, getWsBaseUrl, parseApiError } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import type { TrainingMetricPoint } from '../types/battguard';
import {
  EmptyDataPanel,
  ErrorStatePanel,
  LoadingStatePanel,
  ServiceStateNotice,
  StatusLabel,
} from '../components/ServiceState';

export const ModelTrainingPage: React.FC = () => {
  const { backendOnline, readiness } = useStation();
  const { can } = useAuth();
  const qc = useQueryClient();

  const [datasetId, setDatasetId] = useState('');
  const [architecture, setArchitecture] = useState('yolov8');
  const [modelSize, setModelSize] = useState('s');
  const [epochs, setEpochs] = useState(50);
  const [batchSize, setBatchSize] = useState(16);
  const [imageSize, setImageSize] = useState(640);
  const [learningRate, setLearningRate] = useState(0.001);
  const [device, setDevice] = useState('cpu');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [liveMetrics, setLiveMetrics] = useState<TrainingMetricPoint[]>([]);
  const [liveLogs, setLiveLogs] = useState<string[]>([]);
  const [wsStatus, setWsStatus] = useState<'disconnected' | 'connected'>('disconnected');
  const [actionError, setActionError] = useState<string | null>(null);

  const datasetsQuery = useQuery({
    queryKey: ['datasets'],
    queryFn: api.listDatasets,
    enabled: backendOnline,
    retry: false,
  });

  const jobsQuery = useQuery({
    queryKey: ['training-jobs'],
    queryFn: api.listTrainingJobs,
    enabled: backendOnline,
    refetchInterval: 8000,
    retry: false,
  });

  const jobDetailQuery = useQuery({
    queryKey: ['training-job-detail', selectedJobId],
    queryFn: () => api.getTrainingJob(selectedJobId!),
    enabled: backendOnline && Boolean(selectedJobId),
    retry: false,
  });

  useEffect(() => {
    if (jobDetailQuery.data) {
      setLiveMetrics(jobDetailQuery.data.metrics);
      setLiveLogs(jobDetailQuery.data.logs);
    }
  }, [jobDetailQuery.data]);

  // Connect real WebSocket stream for selected active job
  useEffect(() => {
    if (!backendOnline || !selectedJobId) return;
    const token = getAccessToken();
    if (!token) return;
    const ws = new WebSocket(`${getWsBaseUrl()}/ws/training/${selectedJobId}?token=${encodeURIComponent(token)}`);
    ws.onopen = () => setWsStatus('connected');
    ws.onclose = () => setWsStatus('disconnected');
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as { type: string; metric?: TrainingMetricPoint; log?: string };
        if (msg.type === 'metric' && msg.metric) {
          setLiveMetrics((prev) => [...prev, msg.metric!]);
        }
        if (msg.type === 'log' && msg.log) {
          setLiveLogs((prev) => [...prev.slice(-199), msg.log!]);
        }
        if (msg.type === 'status') {
          void qc.invalidateQueries({ queryKey: ['training-jobs'] });
        }
      } catch {
        // Ignore malformed messages
      }
    };
    return () => ws.close();
  }, [backendOnline, selectedJobId, qc]);

  const startMutation = useMutation({
    mutationFn: api.startTraining,
    onSuccess: (job) => {
      setActionError(null);
      setSelectedJobId(job.id);
      void qc.invalidateQueries({ queryKey: ['training-jobs'] });
    },
    onError: (err) => setActionError(parseApiError(err).message),
  });

  const cancelMutation = useMutation({
    mutationFn: api.cancelTraining,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['training-jobs'] }),
    onError: (err) => setActionError(parseApiError(err).message),
  });

  const handleStart = () => {
    if (!datasetId) {
      setActionError('Select a validated dataset before starting training.');
      return;
    }
    startMutation.mutate({
      dataset_id: datasetId,
      architecture,
      model_size: modelSize,
      epochs,
      batch_size: batchSize,
      image_size: imageSize,
      learning_rate: learningRate,
      device,
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-2xl font-semibold text-slate-100">AI Model Training</h2>
          <p className="text-xs text-slate-400 mt-1">
            Queues real Ultralytics YOLO training jobs via Celery + Redis with PostgreSQL metric logging and WebSocket progress streaming.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <StatusLabel tone={readiness?.cuda_available ? 'green' : 'slate'} label={readiness?.cuda_available ? 'CUDA GPU Ready' : 'CPU Only / Unknown'} />
          <StatusLabel tone={wsStatus === 'connected' ? 'green' : 'slate'} label={`WS: ${wsStatus}`} />
        </div>
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Real YOLO training requires FastAPI, PostgreSQL, Redis, and the Celery worker (`backend/app/workers/tasks.py`) with Ultralytics + PyTorch installed. No fake epoch progress is generated."
          onRetry={() => {
            void datasetsQuery.refetch();
            void jobsQuery.refetch();
          }}
        />
      )}

      {actionError && (
        <div className="px-4 py-2.5 rounded bg-red-500/10 border border-red-500/35 text-xs text-red-300">{actionError}</div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 items-start">
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-3.5 text-xs">
          <h3 className="text-sm font-semibold text-slate-100">Training Configuration</h3>

          <div>
            <label className="block text-slate-400 mb-1">Dataset Version</label>
            <select
              value={datasetId}
              onChange={(e) => setDatasetId(e.target.value)}
              className="w-full px-2.5 py-2 bg-[#0A101D] border border-[#253554] rounded text-slate-100"
            >
              <option value="">Select dataset...</option>
              {datasetsQuery.data?.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.version}) · {d.image_count} imgs
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Architecture</label>
              <select value={architecture} onChange={(e) => setArchitecture(e.target.value)} className="w-full px-2.5 py-2 bg-[#0A101D] border border-[#253554] rounded text-slate-100">
                <option value="yolov8">YOLOv8</option>
                <option value="yolo11">YOLO11</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Model Size</label>
              <select value={modelSize} onChange={(e) => setModelSize(e.target.value)} className="w-full px-2.5 py-2 bg-[#0A101D] border border-[#253554] rounded text-slate-100">
                <option value="n">n (Nano)</option>
                <option value="s">s (Small)</option>
                <option value="m">m (Medium)</option>
                <option value="l">l (Large)</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Epochs</label>
              <input type="number" min={1} max={500} value={epochs} onChange={(e) => setEpochs(Number(e.target.value))} className="w-full px-2.5 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100" />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Batch Size</label>
              <select value={batchSize} onChange={(e) => setBatchSize(Number(e.target.value))} className="w-full px-2.5 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100">
                {[4, 8, 16, 32, 64].map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Image Size</label>
              <select value={imageSize} onChange={(e) => setImageSize(Number(e.target.value))} className="w-full px-2.5 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100">
                {[320, 416, 640, 800].map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Device</label>
              <select value={device} onChange={(e) => setDevice(e.target.value)} className="w-full px-2.5 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100">
                <option value="cpu">cpu</option>
                <option value="0">cuda:0</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Learning Rate</label>
            <input type="number" step="0.0001" value={learningRate} onChange={(e) => setLearningRate(Number(e.target.value))} className="w-full px-2.5 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100" />
          </div>

          <button
            type="button"
            disabled={!backendOnline || !can('training:manage') || startMutation.isPending}
            onClick={handleStart}
            className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-4 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
          >
            <Play className="w-3.5 h-3.5" />
            {startMutation.isPending ? 'Submitting Job...' : 'Start Real Training Job'}
          </button>
        </div>

        <div className="xl:col-span-2 space-y-4">
          {/* Job table */}
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1E2B45] text-sm font-semibold text-slate-100">
              Training Jobs (PostgreSQL)
            </div>
            {jobsQuery.isLoading ? (
              <LoadingStatePanel label="Loading training jobs..." />
            ) : jobsQuery.isError ? (
              <div className="p-4">
                <ErrorStatePanel
                  message={parseApiError(jobsQuery.error).message}
                  onRetry={() => void jobsQuery.refetch()}
                />
              </div>
            ) : jobsQuery.data && jobsQuery.data.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0A101D] text-slate-400 border-b border-[#1E2B45]">
                    <tr>
                      <th className="py-2.5 px-3">Model</th>
                      <th className="py-2.5 px-3">Dataset</th>
                      <th className="py-2.5 px-3 text-right">Epoch</th>
                      <th className="py-2.5 px-3 text-right">mAP50</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#162035]">
                    {jobsQuery.data.map((j) => (
                      <tr key={j.id} onClick={() => setSelectedJobId(j.id)} className="hover:bg-[#121B2D] cursor-pointer">
                        <td className="py-2.5 px-3 font-mono text-slate-100">{j.architecture}{j.model_size}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-400">{j.dataset_version}</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-200">{j.current_epoch}/{j.epochs}</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right text-cyan-300">
                          {j.map50 != null ? `${(j.map50 * 100).toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusLabel
                            tone={j.status === 'completed' ? 'green' : j.status === 'running' ? 'cyan' : j.status === 'failed' ? 'red' : 'amber'}
                            label={j.status}
                          />
                        </td>
                        <td className="py-2.5 px-3">
                          {(j.status === 'running' || j.status === 'queued') && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                cancelMutation.mutate(j.id);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-red-300 bg-red-500/10 border border-red-500/30 rounded"
                            >
                              <Square className="w-3 h-3" /> Cancel
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-4">
                <EmptyDataPanel message="No training jobs have been queued in PostgreSQL yet." />
              </div>
            )}
          </div>

          {/* Live loss & metrics chart */}
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-100 mb-3">Streamed Epoch Metrics</h3>
            {liveMetrics.length > 0 ? (
              <div className="h-[220px]">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={liveMetrics}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#18243B" />
                    <XAxis dataKey="epoch" stroke="#64748B" tick={{ fontSize: 11 }} />
                    <YAxis stroke="#64748B" tick={{ fontSize: 11 }} />
                    <Tooltip contentStyle={{ backgroundColor: '#0D1422', borderColor: '#253554', fontSize: '12px' }} />
                    <Line type="monotone" dataKey="train_loss" name="Train Loss" stroke="#06B6D4" dot={false} />
                    <Line type="monotone" dataKey="val_loss" name="Val Loss" stroke="#F59E0B" dot={false} />
                    <Line type="monotone" dataKey="map50" name="mAP50" stroke="#10B981" dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyDataPanel
                title="No Streamed Metrics"
                message="Metrics appear only when a real Celery/Ultralytics training job emits epoch updates."
              />
            )}
          </div>

          {/* Logs */}
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4">
            <h3 className="text-xs font-semibold text-slate-300 mb-2">Training Logs</h3>
            <pre className="p-3 bg-[#070B14] border border-[#1A253D] rounded font-mono text-[11px] text-slate-400 max-h-40 overflow-y-auto whitespace-pre-wrap">
              {liveLogs.length > 0 ? liveLogs.join('\n') : 'No log output received yet.'}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
