import React from 'react';
import { RefreshCw, Server, Database, Cpu, HardDrive, Camera, ShieldCheck } from 'lucide-react';
import { useStation } from '../context/StationContext';
import { useAuth } from '../context/AuthContext';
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
  const {
    dbHealth,
    readiness,
    systemStatus,
    backendOnline,
    healthLoading,
    backendError,
    cameraStatus,
    refetchHealth,
  } = useStation();
  const { isAdmin } = useAuth();

  const dbConnected =
    dbHealth?.connected ?? systemStatus?.database_connected ?? readiness?.database === 'connected';
  const groqConfigured =
    systemStatus?.groq_vision_configured ?? readiness?.groq_vision_configured ?? false;
  const groqAccessible =
    systemStatus?.groq_vision_accessible ?? readiness?.groq_vision_accessible ?? false;
  const groqModel =
    systemStatus?.groq_vision_model ?? readiness?.groq_vision_model ?? systemStatus?.active_model_version ?? null;
  const aiReady = Boolean(systemStatus?.ai_model_ready ?? readiness?.yolo_model_loaded ?? groqAccessible);
  const modelStatus = systemStatus?.ai_model_status ?? readiness?.ai_model_status;
  const workerOnline = systemStatus?.ai_worker_online ?? false;

  const aiLabel = !backendOnline
    ? 'Unavailable'
    : aiReady
      ? 'Ready'
      : groqConfigured
        ? 'Error'
        : 'Key Missing';

  if (!isAdmin) {
    return (
      <div className="max-w-xl mx-auto py-8 space-y-4">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold text-slate-100">Service Status</h1>
          <button
            type="button"
            onClick={refetchHealth}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-300">Node.js Backend</span>
            <StatusLabel
              tone={healthLoading ? 'slate' : backendOnline ? 'green' : 'red'}
              label={healthLoading ? 'Checking...' : backendOnline ? 'Online' : 'Offline'}
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-300">Neon PostgreSQL Database</span>
            <StatusLabel
              tone={!backendOnline ? 'slate' : dbConnected ? 'green' : 'red'}
              label={!backendOnline ? 'Unavailable' : dbConnected ? 'Connected' : 'Disconnected'}
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-300">Groq Vision AI API</span>
            <StatusLabel
              tone={aiReady ? 'green' : modelStatus === 'error' ? 'red' : backendOnline ? 'amber' : 'slate'}
              label={aiLabel}
            />
          </div>
        </div>
      </div>
    );
  }

  const rows: HealthRow[] = [
    {
      key: 'backend',
      label: 'Node.js Backend',
      icon: Server,
      tone: healthLoading ? 'slate' : backendOnline ? 'green' : 'red',
      value: healthLoading ? 'Checking...' : backendOnline ? 'Online' : 'Offline',
      detail: backendOnline
        ? 'Express API server is responding normally.'
        : backendError || 'Unable to reach the Node.js backend service.',
    },
    {
      key: 'database',
      label: 'Neon PostgreSQL',
      icon: Database,
      tone: !backendOnline ? 'slate' : dbConnected ? 'green' : 'red',
      value: backendOnline ? (dbConnected ? 'Connected' : 'Disconnected') : 'Unavailable',
      detail: backendOnline
        ? dbConnected
          ? `Connected (${dbHealth?.total_tables ?? systemStatus?.total_tables ?? 0} tables, TLS enforced).`
          : dbHealth?.error || 'Database connection check failed.'
        : 'Cannot verify database status while backend is offline.',
    },
    {
      key: 'groq',
      label: 'Groq Vision AI API',
      icon: ShieldCheck,
      tone: aiReady ? 'green' : modelStatus === 'error' ? 'red' : backendOnline ? 'amber' : 'slate',
      value: aiLabel,
      detail: backendOnline
        ? aiReady
          ? `Verified model: ${groqModel ?? 'Active'}.`
          : systemStatus?.ai_model_detail || 'Groq Vision API could not be verified.'
        : 'Backend unavailable.',
    },
    {
      key: 'storage',
      label: 'File Storage',
      icon: HardDrive,
      tone: readiness?.storage_writable ? 'green' : backendOnline ? 'red' : 'slate',
      value: readiness?.storage_writable ? 'Ready' : backendOnline ? 'Error' : 'Unavailable',
      detail: 'Private inspection images, PDF reports, and temporary guest scans.',
    },
    {
      key: 'worker',
      label: 'Edge Workers',
      icon: Cpu,
      tone: workerOnline ? 'green' : 'slate',
      value: workerOnline ? 'Online' : 'Optional',
      detail: workerOnline
        ? `${systemStatus?.workers_online_count ?? 0} worker(s) active.`
        : 'No remote worker devices connected (not required for Groq Vision).',
    },
    {
      key: 'camera',
      label: 'Station Camera',
      icon: Camera,
      tone: cameraStatus === 'connected' ? 'green' : cameraStatus === 'error' ? 'red' : 'slate',
      value: cameraStatus === 'connected' ? 'Connected' : cameraStatus === 'error' ? 'Error' : 'Disconnected',
      detail: 'Local camera status reported by this browser.',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">System Health</h1>
          <p className="text-xs text-slate-400 mt-0.5">Live operational status across core services.</p>
        </div>
        <button
          type="button"
          onClick={refetchHealth}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Status
        </button>
      </div>

      {!healthLoading && !backendOnline && (
        <ServiceStateNotice
          title="Backend Unavailable"
          description={backendError || 'Unable to reach the Node.js backend service.'}
          onRetry={refetchHealth}
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {rows.map((row) => {
          const Icon = row.icon;
          return (
            <div key={row.key} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 space-y-2">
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
    </div>
  );
};
