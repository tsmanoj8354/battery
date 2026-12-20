import React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Camera, Cpu, Database, Server } from 'lucide-react';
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

const TOOLTIP_STYLE = {
  backgroundColor: '#0D1422',
  borderColor: '#253554',
  borderRadius: '6px',
  fontSize: '12px',
  color: '#E6EDF7',
};

export const OverviewPage: React.FC = () => {
  const { user } = useAuth();
  const { backendOnline, readiness, cameraStatus, refetchHealth } = useStation();

  const summaryQuery = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: api.dashboardSummary,
    enabled: backendOnline && Boolean(user),
    retry: false,
  });

  const analyticsQuery = useQuery({
    queryKey: ['dashboard-analytics'],
    queryFn: () => api.dashboardAnalytics(14),
    enabled: backendOnline && Boolean(user),
    retry: false,
  });

  const summary = summaryQuery.data;
  const analytics = analyticsQuery.data;

  const fmt = (val: number | null | undefined, suffix = '') =>
    val === null || val === undefined ? '—' : `${val.toLocaleString()}${suffix}`;

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-medium text-cyan-400 mb-1">
          Intelligent Verification. Safer Assembly. Complete Traceability.
        </p>
        <h2 className="text-2xl font-semibold tracking-tight text-slate-100">Overview Dashboard</h2>
      </div>

      {/* Live Infrastructure Readiness Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg px-4 py-3 flex items-center gap-3">
          <Server className="w-4 h-4 text-cyan-400 shrink-0" />
          <div>
            <div className="text-[11px] text-slate-500">Backend API</div>
            <StatusLabel tone={backendOnline ? 'green' : 'red'} label={backendOnline ? 'Connected' : 'Offline'} />
          </div>
        </div>
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg px-4 py-3 flex items-center gap-3">
          <Database className="w-4 h-4 text-blue-400 shrink-0" />
          <div>
            <div className="text-[11px] text-slate-500">PostgreSQL Database</div>
            <StatusLabel
              tone={readiness?.database === 'connected' ? 'green' : 'red'}
              label={readiness?.database === 'connected' ? 'Connected' : 'Unconnected'}
            />
          </div>
        </div>
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg px-4 py-3 flex items-center gap-3">
          <Cpu className="w-4 h-4 text-amber-400 shrink-0" />
          <div>
            <div className="text-[11px] text-slate-500">YOLO / ONNX Engine</div>
            <StatusLabel
              tone={readiness?.yolo_model_loaded ? 'green' : 'amber'}
              label={readiness?.yolo_model_loaded ? readiness.active_model_version ?? 'Loaded' : 'No Model Loaded'}
            />
          </div>
        </div>
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg px-4 py-3 flex items-center gap-3">
          <Camera className="w-4 h-4 text-emerald-400 shrink-0" />
          <div>
            <div className="text-[11px] text-slate-500">Camera Status</div>
            <StatusLabel
              tone={cameraStatus === 'connected' ? 'green' : cameraStatus === 'error' ? 'red' : 'slate'}
              label={cameraStatus}
            />
          </div>
        </div>
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Required: Running FastAPI backend (/health & /ready), PostgreSQL with Alembic migrations applied, Redis + Celery worker, and authenticated user session."
          onRetry={() => {
            refetchHealth();
            void summaryQuery.refetch();
            void analyticsQuery.refetch();
          }}
        />
      )}

      {backendOnline && !user && (
        <EmptyDataPanel
          title="Sign In Required"
          message="KPIs and analytics are fetched from protected PostgreSQL endpoints. Use Sign In in the top bar to authenticate."
        />
      )}

      {backendOnline && user && (summaryQuery.isLoading || analyticsQuery.isLoading) && (
        <LoadingStatePanel label="Loading dashboard metrics from PostgreSQL..." />
      )}

      {backendOnline && user && summaryQuery.isError && (
        <ErrorStatePanel
          message={parseApiError(summaryQuery.error).message}
          onRetry={() => void summaryQuery.refetch()}
        />
      )}

      {backendOnline && user && analyticsQuery.isError && (
        <ErrorStatePanel
          message={parseApiError(analyticsQuery.error).message}
          onRetry={() => void analyticsQuery.refetch()}
        />
      )}

      {/* Database-backed KPI cards (strictly "—" when unavailable, never fabricated numbers) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {[
          { label: 'Total Assemblies', value: fmt(summary?.total_assemblies), tone: 'text-slate-100' },
          { label: 'Successful Assemblies', value: fmt(summary?.successful_assemblies), tone: 'text-emerald-400' },
          { label: 'Failed Assemblies', value: fmt(summary?.failed_assemblies), tone: 'text-red-400' },
          { label: 'Components Detected', value: fmt(summary?.components_detected), tone: 'text-cyan-400' },
          { label: 'Active AI Model Version', value: summary?.active_model_version ?? 'None loaded', tone: 'text-slate-200' },
          {
            label: 'Average Inspection Time',
            value: summary?.average_inspection_ms != null ? `${summary.average_inspection_ms.toFixed(1)} ms` : '—',
            tone: 'text-blue-400',
          },
          {
            label: 'Model Availability',
            value: summary ? (summary.model_available ? 'Ready' : 'Unavailable') : '—',
            tone: summary?.model_available ? 'text-emerald-400' : 'text-amber-400',
          },
          { label: 'Open Alerts', value: fmt(summary?.open_alerts), tone: 'text-amber-400' },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4">
            <div className="text-xs text-slate-400">{kpi.label}</div>
            <div className={`font-mono tabular-nums text-xl font-semibold mt-1.5 truncate ${kpi.tone}`}>
              {kpi.value}
            </div>
          </div>
        ))}
      </div>

      {/* Real analytics charts */}
      {analytics && analytics.daily_verifications.length > 0 ? (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-100 mb-3">Daily Assembly Verifications</h3>
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={analytics.daily_verifications}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#18243B" />
                  <XAxis dataKey="date" stroke="#64748B" tick={{ fontSize: 11 }} />
                  <YAxis stroke="#64748B" tick={{ fontSize: 11 }} allowDecimals={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar dataKey="passed" name="Passed" stackId="a" fill="#10B981" />
                  <Bar dataKey="hold" name="Hold" stackId="a" fill="#F59E0B" />
                  <Bar dataKey="failed" name="Failed" stackId="a" fill="#EF4444" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-100 mb-3">Detection Performance</h3>
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={analytics.detection_performance}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#18243B" />
                  <XAxis dataKey="date" stroke="#64748B" tick={{ fontSize: 11 }} />
                  <YAxis stroke="#64748B" tick={{ fontSize: 11 }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Line type="monotone" dataKey="avg_confidence" name="Avg Confidence (%)" stroke="#06B6D4" strokeWidth={2} />
                  <Line type="monotone" dataKey="avg_inference_ms" name="Avg Latency (ms)" stroke="#3B82F6" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-100 mb-3">Component Error Distribution</h3>
            <div className="h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={analytics.component_error_distribution}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#18243B" />
                  <XAxis dataKey="error_type" stroke="#64748B" tick={{ fontSize: 10 }} />
                  <YAxis stroke="#64748B" tick={{ fontSize: 11 }} allowDecimals={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar dataKey="count" name="Count" fill="#EF4444" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-100 mb-3">Hourly Manufacturing Activity</h3>
            <div className="h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={analytics.hourly_activity}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#18243B" />
                  <XAxis dataKey="hour" stroke="#64748B" tick={{ fontSize: 11 }} />
                  <YAxis stroke="#64748B" tick={{ fontSize: 11 }} allowDecimals={false} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar dataKey="count" name="Inspections" fill="#06B6D4" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      ) : (
        backendOnline &&
        user &&
        !analyticsQuery.isLoading &&
        !analyticsQuery.isError && (
          <EmptyDataPanel
            message="Charts will populate automatically once real inspections are persisted to PostgreSQL via Live Inspection."
          />
        )
      )}
    </div>
  );
};
