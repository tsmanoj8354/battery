import React, { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowUpRight,
  Camera,
  CheckCircle2,
  Cpu,
  Database,
  FileCheck2,
  Server,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useStation } from '../context/StationContext';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';
import { ServiceStatusIndicator } from '../components/ServiceStatusIndicator';

export const UserDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const { backendOnline, dbOnline, healthLoading, refetchHealth } = useStation();

  const query = useQuery({
    queryKey: ['user', 'dashboard'],
    queryFn: api.userDashboard,
  });

  const aiQuery = useQuery({
    queryKey: ['dashboard', 'groq-status'],
    queryFn: () => api.groqAiStatus(true),
    staleTime: 30000,
    retry: 1,
  });

  const data = query.data;

  const holdCount = useMemo(() => {
    if (!data) return 0;
    if (typeof data.hold_inspections === 'number') return data.hold_inspections;
    return Math.max(0, data.total_scans - data.successful_inspections - data.failed_inspections);
  }, [data]);

  const distribution = useMemo(() => {
    if (!data) return [];
    return [
      { name: 'Passed', value: data.successful_inspections, color: '#10B981', filter: 'PASS' },
      { name: 'Defects', value: data.failed_inspections, color: '#EF4444', filter: 'FAIL' },
      { name: 'Needs Review', value: holdCount, color: '#F59E0B', filter: 'HOLD' },
    ].filter((d) => d.value > 0);
  }, [data, holdCount]);

  // Real last-7-days vs prior-7-days counts from `data.trends` (no synthetic percentages)
  const weeklyContext = useMemo(() => {
    const trends = data?.trends ?? [];
    if (trends.length < 14) return null;
    const prev = trends.slice(0, 7);
    const curr = trends.slice(7);
    const sum = (arr: typeof trends, key: 'passed' | 'failed' | 'hold' | 'all') =>
      arr.reduce(
        (acc, t) => acc + (key === 'all' ? t.passed + t.failed + t.hold : t[key]),
        0
      );
    return {
      all: { curr: sum(curr, 'all'), prev: sum(prev, 'all') },
      passed: { curr: sum(curr, 'passed'), prev: sum(prev, 'passed') },
      failed: { curr: sum(curr, 'failed'), prev: sum(prev, 'failed') },
      hold: { curr: sum(curr, 'hold'), prev: sum(prev, 'hold') },
    };
  }, [data?.trends]);

  const defectAlerts = useMemo(() => {
    return (data?.recent_scans ?? []).filter(
      (s) => s.overall_status === 'FAIL' || s.overall_status === 'HOLD'
    );
  }, [data?.recent_scans]);

  if (query.isLoading) return <LoadingStatePanel label="Loading command center..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  if (!data) return null;

  const formatDelta = (curr: number, prev: number) => {
    if (curr === 0 && prev === 0) return 'No activity in 14d window';
    const diff = curr - prev;
    const sign = diff > 0 ? '+' : '';
    return `${curr} in last 7d (${sign}${diff} vs prior 7d)`;
  };

  const kpis = [
    {
      label: 'Total Inspections',
      value: data.total_scans,
      icon: FileCheck2,
      tone: 'text-cyan-400',
      sub: weeklyContext ? formatDelta(weeklyContext.all.curr, weeklyContext.all.prev) : `${data.reports_count} reports`,
      to: '/user/inspections',
    },
    {
      label: 'Batteries Passed',
      value: data.successful_inspections,
      icon: CheckCircle2,
      tone: 'text-emerald-400',
      sub:
        data.total_scans > 0
          ? `${((data.successful_inspections / data.total_scans) * 100).toFixed(1)}% pass rate`
          : 'Awaiting scans',
      to: '/user/inspections?status=PASS',
    },
    {
      label: 'Defects Identified',
      value: data.failed_inspections,
      icon: XCircle,
      tone: 'text-red-400',
      sub:
        data.total_scans > 0
          ? `${((data.failed_inspections / data.total_scans) * 100).toFixed(1)}% defect rate`
          : '0 defects logged',
      to: '/user/inspections?status=FAIL',
    },
    {
      label: 'Needs Review',
      value: holdCount,
      icon: AlertTriangle,
      tone: 'text-amber-400',
      sub: holdCount > 0 ? 'Operator verification pending' : 'No pending holds',
      to: '/user/inspections?status=HOLD',
    },
  ];

  const hasTrendActivity = data.trends.some((t) => t.passed > 0 || t.failed > 0 || t.hold > 0);

  return (
    <div className="space-y-6">
      {/* Command Center Header */}
      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 bg-tech-grid flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <h1 className="text-xl sm:text-2xl font-semibold text-slate-100 tracking-tight text-balance">
            Battery Intelligence Command Center
          </h1>
          <p className="text-xs text-slate-400">
            AI-powered battery component inspection and quality monitoring.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to="/user/live-scan"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md whitespace-nowrap transition-colors"
          >
            <Camera className="w-3.5 h-3.5" />
            Live Scan
          </Link>
          <Link
            to="/user/upload-scan"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-100 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded-md whitespace-nowrap transition-colors"
          >
            <UploadCloud className="w-3.5 h-3.5 text-cyan-400" />
            Upload &amp; Scan
          </Link>
        </div>
      </div>

      {/* Interactive KPI Strip */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <button
              key={kpi.label}
              type="button"
              onClick={() => navigate(kpi.to)}
              className="group text-left bg-[#0D1422] hover:bg-[#111A2E] border border-[#1E2B45] hover:border-cyan-500/45 rounded-lg p-4 space-y-2 transition-colors"
            >
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>{kpi.label}</span>
                <Icon className={`w-4 h-4 ${kpi.tone}`} />
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-slate-100">
                  {kpi.value}
                </span>
                <ArrowUpRight className="w-3.5 h-3.5 text-slate-600 group-hover:text-cyan-400 transition-colors" />
              </div>
              <div className="text-[11px] font-mono text-slate-500 truncate">{kpi.sub}</div>
            </button>
          );
        })}
      </div>

      {/* Main Analytics Row */}
      <div className="grid lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Battery Inspection Activity</h2>
            <Link to="/user/analytics" className="text-xs text-cyan-400 hover:text-cyan-300 whitespace-nowrap">
              Full Analytics
            </Link>
          </div>
          {!hasTrendActivity ? (
            <EmptyDataPanel message="No inspection activity recorded in the last 14 days." />
          ) : (
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.trends}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E2B45" />
                  <XAxis dataKey="date" stroke="#64748B" fontSize={11} />
                  <YAxis stroke="#64748B" fontSize={11} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#0A101D', borderColor: '#253554', fontSize: '12px' }}
                  />
                  <Bar dataKey="passed" stackId="a" fill="#10B981" name="Passed" />
                  <Bar dataKey="hold" stackId="a" fill="#F59E0B" name="Needs Review" />
                  <Bar dataKey="failed" stackId="a" fill="#EF4444" name="Defects" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Battery Condition Distribution</h2>
            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
              {data.total_scans} total
            </span>
          </div>

          {distribution.length === 0 ? (
            <EmptyDataPanel message="Run Live Scan or Upload & Scan to view condition distribution." />
          ) : (
            <div className="grid sm:grid-cols-2 gap-4 items-center">
              <div className="h-[210px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={distribution}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={48}
                      outerRadius={76}
                      paddingAngle={3}
                    >
                      {distribution.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0A101D', borderColor: '#253554', fontSize: '12px' }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>

              <div className="space-y-2.5 text-xs">
                {distribution.map((d) => {
                  const pct = data.total_scans > 0 ? ((d.value / data.total_scans) * 100).toFixed(1) : '0.0';
                  return (
                    <button
                      key={d.name}
                      type="button"
                      onClick={() => navigate(`/user/inspections?status=${d.filter}`)}
                      className="w-full p-2.5 rounded bg-[#0A101D] border border-[#1E2B45] hover:border-[#2E4268] flex items-center justify-between gap-2 text-left"
                    >
                      <span className="inline-flex items-center gap-2 text-slate-200">
                        <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: d.color }} />
                        {d.name}
                      </span>
                      <span className="font-mono tabular-nums text-slate-300">
                        {d.value} ({pct}%)
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Operational Row: Recent Inspections + Defect Alerts */}
      <div className="grid lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#1E2B45] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Recent Inspections</h2>
            <Link to="/user/inspections" className="text-xs text-cyan-400 hover:text-cyan-300">
              View All
            </Link>
          </div>
          {data.recent_scans.length === 0 ? (
            <div className="p-5">
              <EmptyDataPanel message="No inspections recorded yet." />
            </div>
          ) : (
            <div className="divide-y divide-[#18233A] text-xs">
              {data.recent_scans.slice(0, 6).map((scan) => (
                <button
                  key={scan.id}
                  type="button"
                  onClick={() => navigate(`/user/inspections?inspection=${scan.id}`)}
                  className="w-full px-5 py-3 bg-[#0A101D] hover:bg-[#111A2E] flex items-center justify-between gap-3 text-left transition-colors"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-slate-100 truncate">
                      {scan.battery_serial ?? scan.id.slice(0, 8)}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                      {new Date(scan.created_at).toLocaleString()}
                      {scan.source_mode ? ` · ${scan.source_mode}` : ''}
                      {typeof scan.detections_count === 'number' ? ` · ${scan.detections_count} components` : ''}
                    </div>
                  </div>
                  <span
                    className={`font-mono font-semibold text-[11px] shrink-0 ${
                      scan.overall_status === 'PASS'
                        ? 'text-emerald-400'
                        : scan.overall_status === 'FAIL'
                          ? 'text-red-400'
                          : 'text-amber-400'
                    }`}
                  >
                    {scan.overall_status}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#1E2B45] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Recent Defect Alerts</h2>
            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
              {defectAlerts.length} flagged
            </span>
          </div>
          {defectAlerts.length === 0 ? (
            <div className="p-5">
              <EmptyDataPanel message="No defect or review alerts in recent inspections." />
            </div>
          ) : (
            <div className="divide-y divide-[#18233A] text-xs">
              {defectAlerts.slice(0, 6).map((alert) => (
                <button
                  key={alert.id}
                  type="button"
                  onClick={() => navigate(`/user/inspections?inspection=${alert.id}`)}
                  className="w-full px-5 py-3 bg-[#0A101D] hover:bg-[#131D32] flex items-start justify-between gap-3 text-left"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        alert.overall_status === 'FAIL' ? 'text-red-400' : 'text-amber-400'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="font-mono text-slate-100 truncate">
                        {alert.battery_serial ?? alert.id.slice(0, 8)}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {alert.overall_status === 'FAIL'
                          ? `${alert.defect_count ?? 1} defect(s) detected`
                          : 'Uncertain inspection requiring review'}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                        {new Date(alert.created_at).toLocaleString()}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`font-mono text-[11px] font-semibold shrink-0 ${
                      alert.overall_status === 'FAIL' ? 'text-red-400' : 'text-amber-400'
                    }`}
                  >
                    {alert.overall_status}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Live Infrastructure & AI Service Readiness */}
      <ServiceStatusIndicator
        onRefresh={() => {
          void refetchHealth();
          void aiQuery.refetch();
        }}
        refreshing={healthLoading || aiQuery.isFetching}
        items={[
          {
            key: 'backend',
            label: 'Backend API',
            value: healthLoading ? 'Checking' : backendOnline ? 'Connected' : 'Offline',
            state: healthLoading ? 'checking' : backendOnline ? 'online' : 'offline',
          },
          {
            key: 'db',
            label: 'Neon PostgreSQL',
            value: healthLoading ? 'Checking' : dbOnline ? 'Connected' : 'Unavailable',
            state: healthLoading ? 'checking' : dbOnline ? 'online' : 'offline',
          },
          {
            key: 'ai',
            label: 'Groq Vision AI',
            value: aiQuery.isLoading
              ? 'Checking'
              : aiQuery.data?.accessible
                ? aiQuery.data.selected_model || 'Ready'
                : 'Unavailable',
            state: aiQuery.isLoading
              ? 'checking'
              : aiQuery.data?.accessible
                ? 'online'
                : 'degraded',
            detail: aiQuery.data?.detail,
          },
          {
            key: 'archive',
            label: 'Saved Photos / Reports',
            value: `${data.photos_count} / ${data.reports_count}`,
            state: 'idle',
          },
        ]}
      />

      {/* Quick Hardware/Backend Cards */}
      <div className="grid sm:grid-cols-3 gap-4 text-xs">
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 flex items-center gap-3">
          <Cpu className="w-5 h-5 text-cyan-400 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold text-slate-200">AI Service Status</div>
            <div className="font-mono text-[11px] text-slate-400 truncate mt-0.5">
              {aiQuery.data?.selected_model || aiQuery.data?.detail || 'Verifying model availability...'}
            </div>
          </div>
        </div>
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 flex items-center gap-3">
          <Server className="w-5 h-5 text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold text-slate-200">Backend &amp; API Gateway</div>
            <div className="font-mono text-[11px] text-slate-400 truncate mt-0.5">
              {backendOnline ? 'Express API operational on same-origin /api' : 'Connection error — retry'}
            </div>
          </div>
        </div>
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 flex items-center gap-3">
          <Database className="w-5 h-5 text-blue-400 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold text-slate-200">Neon PostgreSQL</div>
            <div className="font-mono text-[11px] text-slate-400 truncate mt-0.5">
              {dbOnline ? 'Persistent inspection & report storage ready' : 'Database connection unavailable'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
