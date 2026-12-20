import React from 'react';
import { BookOpen, ExternalLink, Lock, Radio } from 'lucide-react';
import { getApiBaseUrl, getBackendOriginUrl, getWsBaseUrl } from '../services/api';
import { useStation } from '../context/StationContext';
import { StatusLabel } from '../components/ServiceState';

interface EndpointSpec {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'WS';
  path: string;
  auth: string;
  summary: string;
}

const ENDPOINTS: EndpointSpec[] = [
  { method: 'GET', path: '/health', auth: 'Public', summary: 'Backend liveness check and version.' },
  { method: 'GET', path: '/api/health', auth: 'Public', summary: 'API-prefixed liveness check.' },
  { method: 'GET', path: '/ready', auth: 'Public', summary: 'Database, Redis, YOLO, ONNX, CUDA, and storage readiness.' },
  { method: 'GET', path: '/api/ready', auth: 'Public', summary: 'API-prefixed readiness probe.' },
  { method: 'GET', path: '/api/system/status', auth: 'Public', summary: 'Live API, Neon DB, AI model, AI worker, and guest storage status.' },
  { method: 'GET', path: '/api/workers/status', auth: 'Public', summary: 'Lists registered GPU workers and online/offline heartbeat status.' },
  { method: 'POST', path: '/api/workers/heartbeat', auth: 'X-Worker-Token', summary: 'Authenticated local GPU worker heartbeat check-in.' },
  { method: 'GET', path: '/api/auth/status', auth: 'Public', summary: 'Checks admin provisioning and MFA policy.' },
  { method: 'POST', path: '/api/auth/register', auth: 'Public', summary: 'Registers a standard User account (never Administrator).' },
  { method: 'POST', path: '/api/auth/bootstrap', auth: 'First-run only', summary: 'Creates the initial Administrator account.' },
  { method: 'POST', path: '/api/auth/login', auth: 'Public', summary: 'Authenticates user and issues JWT + HttpOnly refresh cookie.' },
  { method: 'POST', path: '/api/auth/admin-login', auth: 'Admin + TOTP MFA', summary: 'Dedicated administrator login with audit logging.' },
  { method: 'POST', path: '/api/auth/refresh', auth: 'HttpOnly Cookie', summary: 'Rotates refresh cookie and returns new access token.' },
  { method: 'POST', path: '/api/auth/forgot-password', auth: 'Public', summary: 'Issues password reset token (dispatched if SMTP configured).' },
  { method: 'POST', path: '/api/auth/reset-password', auth: 'Reset Token', summary: 'Resets password and revokes prior active sessions.' },
  { method: 'POST', path: '/api/auth/logout', auth: 'Authenticated', summary: 'Revokes refresh cookie and clears client session.' },
  { method: 'GET', path: '/api/auth/me', auth: 'Authenticated', summary: 'Returns current user profile and permissions.' },
  { method: 'POST', path: '/api/public/scan', auth: 'Public Guest', summary: 'Temporary AI scan without account or permanent storage.' },
  { method: 'GET', path: '/api/user/dashboard', auth: 'Authenticated', summary: 'Personal KPIs, inspection trends, and recent scans.' },
  { method: 'GET', path: '/api/user/profile', auth: 'Authenticated', summary: 'Reads personal profile metadata.' },
  { method: 'POST', path: '/api/user/scan', auth: 'Authenticated', summary: 'Saves photo, inspection, detections, and PDF report to account.' },
  { method: 'POST', path: '/api/user/claim-guest-scan', auth: 'Authenticated', summary: 'Explicitly imports a temporary guest scan after user confirmation.' },
  { method: 'GET', path: '/api/user/inspections', auth: 'Authenticated', summary: 'Paginated inspections strictly owned by current user.' },
  { method: 'GET', path: '/api/user/photos', auth: 'Authenticated', summary: 'Lists private inspection photos owned by current user.' },
  { method: 'GET', path: '/api/user/photos/{id}/file', auth: 'Owner Only', summary: 'Authenticated proxy stream for private photo image.' },
  { method: 'GET', path: '/api/user/reports', auth: 'Authenticated', summary: 'Lists downloadable PDF reports owned by current user.' },
  { method: 'GET', path: '/api/user/reports/{id}/download', auth: 'Owner Only', summary: 'Downloads ownership-verified PDF inspection report.' },
  { method: 'GET', path: '/api/admin/dashboard', auth: 'Administrator', summary: 'System-wide database counts and model status.' },
  { method: 'GET', path: '/api/admin/users', auth: 'Administrator', summary: 'Lists and searches registered accounts.' },
  { method: 'GET', path: '/api/admin/guests', auth: 'Administrator', summary: 'Anonymized temporary guest scan sessions.' },
  { method: 'GET', path: '/api/admin/inspections', auth: 'Administrator', summary: 'System-wide persisted inspections.' },
  { method: 'GET', path: '/api/admin/analytics', auth: 'Administrator', summary: 'Daily inspection analytics across accounts.' },
  { method: 'GET', path: '/api/admin/audit-logs', auth: 'Administrator', summary: 'Hash-chained audit log entries.' },
  { method: 'GET', path: '/api/stations', auth: 'Authenticated', summary: 'Lists registered manufacturing stations.' },
  { method: 'GET', path: '/api/dashboard/summary', auth: 'Authenticated', summary: 'Aggregated KPI counts and active model status.' },
  { method: 'GET', path: '/api/dashboard/analytics', auth: 'Authenticated', summary: 'Daily pass/fail, hourly throughput, error breakdown.' },
  { method: 'GET', path: '/api/datasets', auth: 'Authenticated', summary: 'Lists dataset versions and validation stats.' },
  { method: 'GET', path: '/api/datasets/{id}', auth: 'Authenticated', summary: 'Returns dataset metadata and image list.' },
  { method: 'POST', path: '/api/datasets/upload', auth: 'datasets:manage', summary: 'Uploads and validates a .zip YOLO dataset archive.' },
  { method: 'POST', path: '/api/datasets/{id}/validate', auth: 'datasets:manage', summary: 'Re-validates stored dataset files and duplicates.' },
  { method: 'DELETE', path: '/api/datasets/{id}', auth: 'datasets:manage', summary: 'Deletes a dataset version record.' },
  { method: 'POST', path: '/api/training/start', auth: 'training:manage', summary: 'Queues a real Celery/YOLO training job.' },
  { method: 'GET', path: '/api/training/jobs', auth: 'Authenticated', summary: 'Lists training jobs with latest epoch metrics.' },
  { method: 'GET', path: '/api/training/jobs/{id}', auth: 'Authenticated', summary: 'Returns full epoch metric history and logs.' },
  { method: 'POST', path: '/api/training/jobs/{id}/cancel', auth: 'training:manage', summary: 'Marks a training job as cancelled.' },
  { method: 'GET', path: '/api/models', auth: 'Authenticated', summary: 'Lists trained model versions and deployment status.' },
  { method: 'POST', path: '/api/models/{id}/evaluate', auth: 'models:manage', summary: 'Runs holdout test split evaluation via Ultralytics.' },
  { method: 'POST', path: '/api/models/{id}/export-onnx', auth: 'models:manage', summary: 'Exports PyTorch weights to ONNX and validates runtime.' },
  { method: 'POST', path: '/api/models/{id}/activate', auth: 'models:manage', summary: 'Loads ONNX-validated model as active inference engine.' },
  { method: 'POST', path: '/api/models/{id}/rollback', auth: 'models:manage', summary: 'Rolls active model back to a prior validated version.' },
  { method: 'POST', path: '/api/inspection/start', auth: 'inspection:run', summary: 'Starts an operator inspection session for a serial.' },
  { method: 'POST', path: '/api/inspection/stop', auth: 'inspection:run', summary: 'Stops an active inspection session.' },
  { method: 'POST', path: '/api/inspection/image', auth: 'inspection:run', summary: 'Runs YOLO + ArUco orientation check and writes audit hash.' },
  { method: 'GET', path: '/api/inspections', auth: 'Authenticated', summary: 'Paginated verification history (alias: /api/inspection/history).' },
  { method: 'GET', path: '/api/sop', auth: 'Authenticated', summary: 'Lists active SOP definitions and ordered steps.' },
  { method: 'GET', path: '/api/sop/{id}', auth: 'Authenticated', summary: 'Returns SOP steps annotated with latest unit status.' },
  { method: 'POST', path: '/api/sop/verify-step', auth: 'Authenticated / sop:override', summary: 'Links an inspection or authorized override to SOP audit chain.' },
  { method: 'GET', path: '/api/alerts', auth: 'Authenticated', summary: 'Lists active and historical station alerts.' },
  { method: 'POST', path: '/api/alerts/{id}/acknowledge', auth: 'Authenticated', summary: 'Acknowledges an alert with operator code.' },
  { method: 'GET', path: '/api/audit', auth: 'audit:read', summary: 'Paginated tamper-evident SHA-256 hash-chained audit logs.' },
  { method: 'POST', path: '/api/audit/verify', auth: 'audit:read', summary: 'Recomputes and verifies entire SHA-256 audit chain.' },
  { method: 'GET', path: '/api/users', auth: 'users:manage', summary: 'Lists platform operator accounts and roles.' },
  { method: 'POST', path: '/api/users', auth: 'users:manage', summary: 'Creates a new operator account with RBAC role.' },
  { method: 'PATCH', path: '/api/users/{id}', auth: 'users:manage', summary: 'Updates operator role or active status.' },
  { method: 'WS', path: '/ws/events?token=<jwt>', auth: 'JWT Query Token', summary: 'Real-time event bus invalidating live dashboard queries.' },
  { method: 'WS', path: '/ws/training/{job_id}?token=<jwt>', auth: 'JWT Query Token', summary: 'Real-time Redis pub/sub stream for YOLO epoch metrics.' },
];

const METHOD_CLASSES: Record<EndpointSpec['method'], string> = {
  GET: 'text-emerald-400',
  POST: 'text-cyan-400',
  PATCH: 'text-amber-400',
  DELETE: 'text-red-400',
  WS: 'text-violet-400',
};

export const ApiDocsPage: React.FC = () => {
  const { backendOnline } = useStation();
  const origin = getBackendOriginUrl();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100 flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-cyan-400" />
            <span>API Documentation</span>
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Complete REST and WebSocket contract connecting BattGuard Edge frontend to FastAPI backend.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <StatusLabel tone={backendOnline ? 'green' : 'red'} label={backendOnline ? 'Live' : 'BACKEND DISCONNECTED'} />
          {origin ? (
            <>
              <a
                href={`${origin}/docs`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md"
              >
                <span>Open Swagger UI</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <a
                href={`${origin}/openapi.json`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded-md"
              >
                <span>OpenAPI JSON</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </>
          ) : (
            <span className="text-xs font-mono text-amber-300">Set VITE_API_BASE_URL to enable Swagger links</span>
          )}
        </div>
      </div>

      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="flex items-start gap-2.5">
          <Lock className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
          <div>
            <div className="text-slate-200 font-medium">Authentication & Session Handling</div>
            <div className="text-slate-400 mt-0.5">
              Base URL: <span className="font-mono text-cyan-300">{getApiBaseUrl() || 'NOT CONFIGURED'}</span>. Bearer JWT tokens stay in
              JS memory only; HTTP 401 responses automatically clear the session and redirect to sign in.
            </div>
          </div>
        </div>
        <div className="flex items-start gap-2.5">
          <Radio className="w-4 h-4 text-violet-400 shrink-0 mt-0.5" />
          <div>
            <div className="text-slate-200 font-medium">WebSocket Streams</div>
            <div className="text-slate-400 mt-0.5">
              Events bus at <span className="font-mono text-slate-200">{getWsBaseUrl() ? `${getWsBaseUrl()}/ws/events` : 'NOT CONFIGURED'}</span>. Connections
              without a valid JWT close immediately with code <span className="font-mono">4401</span>.
            </div>
          </div>
        </div>
      </div>

      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-slate-400">
              <tr>
                <th className="px-4 py-3 font-medium w-20">Method</th>
                <th className="px-4 py-3 font-medium">Endpoint</th>
                <th className="px-4 py-3 font-medium w-44">Access / Scope</th>
                <th className="px-4 py-3 font-medium">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#162035]">
              {ENDPOINTS.map((ep) => (
                <tr key={`${ep.method}-${ep.path}`} className="hover:bg-[#11192A]">
                  <td className={`px-4 py-2.5 font-mono font-semibold ${METHOD_CLASSES[ep.method]}`}>{ep.method}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-100 whitespace-nowrap">{ep.path}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-400 whitespace-nowrap">{ep.auth}</td>
                  <td className="px-4 py-2.5 text-slate-300">{ep.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
