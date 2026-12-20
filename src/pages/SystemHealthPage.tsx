import React from 'react';
import { RefreshCw, Server, Database, Cpu, HardDrive, Camera, Radio, Layers, ShieldCheck, Trash2 } from 'lucide-react';
import { useStation } from '../context/StationContext';
import { useAuth } from '../context/AuthContext';
import { getApiBaseUrl, getBackendOriginUrl, getWsBaseUrl } from '../services/api';
import { ServiceStateNotice, StatusLabel } from '../components/ServiceState';

interface HealthRow {
  key: string;
  label: string;
  icon: React.FC<{ className?: string }>;
  tone: 'green' | 'amber' | 'red' | 'slate';
  value: string;
  detail: string;
}

export const SystemHealthPage: React.FC = () => {
  const { health, dbHealth, readiness, systemStatus, backendOnline, backendError, cameraStatus, refetchHealth } = useStation();
  const { isAdmin } = useAuth();

  const dbConnected =
    dbHealth?.connected ?? systemStatus?.database_connected ?? readiness?.database === 'connected';
  const modelReady = systemStatus?.ai_model_ready ?? Boolean(readiness?.yolo_model_loaded);
  const modelStatus = systemStatus?.ai_model_status ?? readiness?.ai_model_status;
  const modelLabel =
    systemStatus?.ai_model_label ??
    readiness?.ai_model_label ??
    (modelReady ? 'AI MODEL READY' : backendOnline ? 'MODEL NOT CONFIGURED' : 'AI MODEL UNAVAILABLE');
  const workerOnline = systemStatus?.ai_worker_online ?? false;
  const guestStorageReady = systemStatus?.guest_storage_ready ?? false;
  const migStatus = dbHealth?.migration_status ?? systemStatus?.migration_status ?? readiness?.migration_status ?? 'unknown';
  const redisState = readiness?.redis ?? systemStatus?.redis_status ?? 'not_configured';

  const coreTables = dbHealth?.core_tables ?? systemStatus?.core_tables ?? readiness?.core_tables;
  const missingTables = dbHealth?.missing_tables ?? systemStatus?.missing_tables ?? readiness?.missing_tables ?? [];
  const verifiedCoreCount = coreTables ? Object.values(coreTables).filter(Boolean).length : null;
  const totalCoreCount = coreTables ? Object.keys(coreTables).length : 6;
  const dbCfg = dbHealth?.database_config ?? systemStatus?.database_config ?? readiness?.database_config;
  const dbDetailParts = [`Verified live via /api/health/db (SELECT 1) · Migration: ${migStatus}`];
  if (verifiedCoreCount !== null) {
    dbDetailParts.push(
      missingTables.length > 0
        ? `Core tables: ${verifiedCoreCount}/${totalCoreCount} (missing: ${missingTables.join(', ')})`
        : `Core tables: ${verifiedCoreCount}/${totalCoreCount} verified`
    );
  }
  if (dbCfg?.ssl_enforced) {
    dbDetailParts.push('SSL enforced');
  }

  const rows: HealthRow[] = [
    {
      key: 'frontend',
      label: 'Frontend SPA',
      icon: Layers,
      tone: 'green',
      value: 'ONLINE',
      detail: `React + Vite client running at ${window.location.origin}`,
    },
    {
      key: 'backend',
      label: 'FastAPI Backend',
      icon: Server,
      tone: backendOnline ? 'green' : 'red',
      value: backendOnline ? 'API ONLINE' : 'API OFFLINE',
      detail: backendOnline
        ? `Version ${health?.version ?? 'unknown'} at ${getBackendOriginUrl()} · Last ping ${health?.timestamp ?? '—'}`
        : backendError ?? `Cannot reach ${getApiBaseUrl() || '(VITE_API_BASE_URL not configured)'}`,
    },
    {
      key: 'database',
      label: 'Neon PostgreSQL Database',
      icon: Database,
      tone: dbConnected && missingTables.length === 0 ? 'green' : dbConnected ? 'amber' : 'red',
      value: backendOnline
        ? dbConnected
          ? missingTables.length > 0
            ? 'SCHEMA INCOMPLETE'
            : 'DATABASE CONNECTED'
          : 'DATABASE DISCONNECTED'
        : 'DATABASE DISCONNECTED',
      detail: backendOnline
        ? `${dbDetailParts.join(' · ')}.`
        : 'Cannot verify database connectivity while FastAPI backend is offline.',
    },
    {
      key: 'yolo',
      label: 'AI Inference Model',
      icon: ShieldCheck,
      tone: modelReady ? 'green' : modelStatus === 'error' ? 'red' : backendOnline ? 'amber' : 'red',
      value: modelLabel,
      detail: backendOnline
        ? systemStatus?.ai_model_detail ??
          (modelReady
            ? `Active model version: ${systemStatus?.active_model_version ?? readiness?.active_model_version ?? 'loaded'}`
            : 'MODEL NOT CONFIGURED — Deploy, export to ONNX, and activate model weights before scanning.')
        : 'Backend offline; model availability cannot be confirmed.',
    },
    {
      key: 'worker',
      label: 'Local AI GPU Worker',
      icon: Cpu,
      tone: workerOnline ? 'green' : backendOnline ? 'amber' : 'slate',
      value: workerOnline ? 'AI WORKER ONLINE' : 'AI WORKER OFFLINE',
      detail: workerOnline
        ? `${systemStatus?.workers_online_count ?? 0} of ${systemStatus?.workers_total_count ?? 0} registered worker(s) active.`
        : 'No local GPU worker has reported a recent heartbeat via /api/workers/heartbeat.',
    },
    {
      key: 'guest_storage',
      label: 'Guest Temporary Storage',
      icon: Trash2,
      tone: guestStorageReady ? 'green' : backendOnline ? 'red' : 'slate',
      value: guestStorageReady ? 'GUEST STORAGE READY' : backendOnline ? 'GUEST STORAGE ERROR' : 'UNAVAILABLE',
      detail: backendOnline
        ? `Retention: ${systemStatus?.guest_temp_retention_minutes ?? '—'} min · Active temp files: ${systemStatus?.guest_active_temp_files ?? 0} · Expired purged: ${systemStatus?.guest_expired_cleaned ?? 0}.`
        : 'Backend offline; temporary guest storage cleanup status unavailable.',
    },
    {
      key: 'redis',
      label: 'Redis Job Broker',
      icon: Radio,
      tone: redisState === 'connected' ? 'green' : redisState === 'not_configured' ? 'slate' : backendOnline ? 'amber' : 'slate',
      value:
        redisState === 'connected'
          ? 'CONNECTED'
          : redisState === 'not_configured'
            ? 'NOT CONFIGURED'
            : backendOnline
              ? 'DISCONNECTED'
              : 'UNAVAILABLE',
      detail:
        redisState === 'not_configured'
          ? 'Optional: only required if running Celery background training jobs.'
          : 'Required for Celery background queue and live training metric WebSocket streaming.',
    },
    {
      key: 'storage',
      label: 'Private Artifact Storage',
      icon: HardDrive,
      tone: readiness?.storage_writable ? 'green' : backendOnline ? 'red' : 'slate',
      value: readiness?.storage_writable ? 'WRITABLE' : backendOnline ? 'ERROR' : 'UNAVAILABLE',
      detail: 'Stores private user photos, PDF reports, datasets, YOLO weights, and ONNX exports.',
    },
    {
      key: 'camera',
      label: 'Browser Camera Feed',
      icon: Camera,
      tone: cameraStatus === 'connected' ? 'green' : cameraStatus === 'error' ? 'red' : 'slate',
      value: cameraStatus.toUpperCase(),
      detail: 'Client WebRTC/getUserMedia status reported by the scanner camera module.',
    },
  ];

  const diagnosticLines = [
    ...(systemStatus?.details ?? []),
    ...(readiness?.details ?? []),
  ].filter((v, idx, arr) => arr.indexOf(v) === idx);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">System Health</h1>
          <p className="text-xs text-slate-400 mt-1">
            Live service status probed directly from /api/health, /api/ready, and /api/system/status. No simulated states are shown.
          </p>
        </div>
        <button
          type="button"
          onClick={refetchHealth}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Re-check All Services
        </button>
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Configure VITE_API_BASE_URL in the Render Static Site environment settings (or .env locally) and deploy the FastAPI Web Service connected to Neon PostgreSQL."
          onRetry={refetchHealth}
        />
      )}

      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div>
          <div className="text-slate-500 mb-1">API Base URL</div>
          <div className="font-mono text-cyan-300 break-all">{getApiBaseUrl() || 'NOT CONFIGURED (set VITE_API_BASE_URL)'}</div>
        </div>
        <div>
          <div className="text-slate-500 mb-1">WebSocket Origin</div>
          <div className="font-mono text-slate-200 break-all">{getWsBaseUrl() ? `${getWsBaseUrl()}/ws/events` : 'NOT CONFIGURED'}</div>
        </div>
        <div>
          <div className="text-slate-500 mb-1">Overall Status</div>
          <div className="font-mono text-slate-200">
            {backendOnline
              ? dbConnected && guestStorageReady
                ? modelReady
                  ? 'READY FOR SCANNING'
                  : 'API READY — MODEL NOT CONFIGURED'
                : 'DEGRADED'
              : 'BACKEND DISCONNECTED'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {rows.map((row) => {
          const Icon = row.icon;
          return (
            <div key={row.key} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 text-slate-100 text-sm font-medium min-w-0">
                  <Icon className="w-4 h-4 text-cyan-400 shrink-0" />
                  <span className="truncate">{row.label}</span>
                </div>
                <StatusLabel tone={row.tone} label={row.value} />
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">{row.detail}</p>
            </div>
          );
        })}
      </div>

      {isAdmin && diagnosticLines.length > 0 && (
        <div className="bg-[#0D1422] border border-amber-500/35 rounded-lg p-4 space-y-2">
          <h2 className="text-sm font-semibold text-amber-300">Administrator Diagnostic Details (No Secrets Exposed)</h2>
          <ul className="space-y-1 text-xs font-mono text-amber-100/85 list-disc list-inside">
            {diagnosticLines.map((d, idx) => (
              <li key={idx}>{d}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
