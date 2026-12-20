import React, { useState } from 'react';
import { RefreshCw, Save } from 'lucide-react';
import { getApiBaseUrl, setApiBaseUrl } from '../services/api';
import { useStation } from '../context/StationContext';
import { StatusLabel } from '../components/ServiceState';

export const SystemSettingsPage: React.FC = () => {
  const { backendOnline, readiness, refetchHealth, stationCode, setStationCode } = useStation();
  const [urlInput, setUrlInput] = useState(getApiBaseUrl());
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const handleSaveUrl = () => {
    try {
      setApiBaseUrl(urlInput);
      const normalized = getApiBaseUrl();
      setUrlInput(normalized);
      setStatusMsg(`Runtime API base URL set to ${normalized}. Re-checking backend health...`);
      refetchHealth();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Invalid API URL');
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-semibold text-slate-100">System Settings & Diagnostics</h2>
        <p className="text-xs text-slate-400 mt-1">
          Configure the FastAPI backend endpoint, inspect live dependency readiness, and review on-premise deployment commands.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4 text-xs">
          <h3 className="text-sm font-semibold text-slate-100">Backend API Connection</h3>
          <div>
            <label className="block text-slate-400 mb-1">
              FastAPI Base URL (configured via <span className="font-mono text-slate-300">VITE_API_BASE_URL</span>)
            </label>
            <div className="flex gap-2">
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://battguard-edge-api.onrender.com/api"
                className="flex-1 px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100"
              />
              <button
                type="button"
                onClick={handleSaveUrl}
                className="inline-flex items-center gap-1.5 px-3 py-2 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                Apply
              </button>
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">
              Runtime overrides live in memory only. Set <span className="font-mono">VITE_API_BASE_URL</span> in your deployment environment for persistent configuration.
            </p>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Default Station Code</label>
            <input
              type="text"
              value={stationCode}
              onChange={(e) => setStationCode(e.target.value)}
              className="w-40 px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100"
            />
          </div>

          {statusMsg && <div className="font-mono text-cyan-300">{statusMsg}</div>}
        </div>

        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">Live Readiness Diagnostics (/ready)</h3>
            <button
              type="button"
              onClick={refetchHealth}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#121B2D] border border-[#253554] rounded text-slate-200"
            >
              <RefreshCw className="w-3 h-3" /> Check
            </button>
          </div>
          <div className="space-y-2 pt-1">
            {[
              ['FastAPI Health', backendOnline ? 'Healthy' : 'Unreachable', backendOnline ? 'green' : 'red'],
              ['PostgreSQL', readiness?.database ?? 'disconnected', readiness?.database === 'connected' ? 'green' : 'red'],
              ['Migrations', readiness?.migration_status ?? 'unknown', readiness?.migration_status === 'current' || readiness?.migration_status === 'applied' ? 'green' : 'amber'],
              ['Redis Broker', readiness?.redis === 'not_configured' ? 'Not Configured (Optional)' : readiness?.redis ?? 'disconnected', readiness?.redis === 'connected' ? 'green' : readiness?.redis === 'not_configured' ? 'slate' : 'red'],
              ['Celery Worker', readiness?.celery_worker === 'not_configured' ? 'Not Configured (Optional)' : readiness?.celery_worker ?? 'disconnected', readiness?.celery_worker === 'connected' ? 'green' : readiness?.celery_worker === 'not_configured' ? 'slate' : 'amber'],
              ['AI Inference Model', readiness?.yolo_model_loaded ? readiness.active_model_version ?? 'AI MODEL READY' : readiness?.ai_model_label ?? 'MODEL NOT CONFIGURED', readiness?.yolo_model_loaded ? 'green' : 'amber'],
              ['ONNX Runtime', readiness?.onnx_runtime_available ? 'Available' : 'Unavailable', readiness?.onnx_runtime_available ? 'green' : 'amber'],
              ['CUDA GPU', readiness?.cuda_available ? 'Available' : 'CPU Only', readiness?.cuda_available ? 'green' : 'slate'],
              ['Persistent Storage', readiness?.storage_writable ? 'Writable' : 'Unverified', readiness?.storage_writable ? 'green' : 'amber'],
            ].map(([label, value, tone]) => (
              <div key={String(label)} className="flex items-center justify-between py-1.5 border-b border-[#162035]">
                <span className="text-slate-400">{label}</span>
                <StatusLabel tone={tone as 'green' | 'red' | 'amber' | 'slate'} label={String(value)} />
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-2 text-xs">
        <h3 className="text-sm font-semibold text-slate-100">Production Deployment Environment Variables</h3>
        <pre className="p-3 bg-[#070B14] border border-[#1A253D] rounded font-mono text-slate-300 overflow-x-auto">
{`# Render Web Service — Backend API (FastAPI + Neon PostgreSQL)
DATABASE_URL=postgresql://USER:PASSWORD@HOST.neon.tech/battguard_edge?sslmode=require
SECRET_KEY=<auto-generated-by-render-or-32+-char-random-secret>
FRONTEND_ORIGIN=https://battguard-edge-frontend.onrender.com
ENVIRONMENT=production
COOKIE_SECURE=true
COOKIE_SAMESITE=none
WORKER_API_TOKEN=<auto-generated-by-render-for-local-gpu-worker>

# Render Static Site — Frontend SPA (NEVER put DATABASE_URL here)
VITE_API_BASE_URL=https://battguard-edge-api.onrender.com/api

# First-run migration & Administrator provisioning on backend service shell
alembic upgrade head
python -m app.cli verify-db
python -m app.cli create-admin --email admin@example.com --name "Lead Admin" --operator-code ADM-001`}
        </pre>
      </div>
    </div>
  );
};
