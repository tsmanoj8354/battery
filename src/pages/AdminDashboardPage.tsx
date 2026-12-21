import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Bell, CheckCircle2, FileCheck2, Percent, ShieldCheck, Users, XCircle } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const AdminDashboardPage: React.FC = () => {
  const dashQuery = useQuery({ queryKey: ['admin', 'dashboard'], queryFn: api.adminDashboard });
  const analyticsQuery = useQuery({ queryKey: ['admin', 'analytics'], queryFn: api.adminAnalytics });

  if (dashQuery.isLoading) return <LoadingStatePanel label="Loading overview..." />;
  if (dashQuery.isError) {
    const parsed = parseApiError(dashQuery.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void dashQuery.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void dashQuery.refetch()} />
    );
  }

  const d = dashQuery.data;
  if (!d) return null;

  const passed = d.passed_inspections ?? 0;
  const failed = d.failed_inspections ?? 0;
  const defectRate =
    d.total_inspections > 0 ? `${((failed / d.total_inspections) * 100).toFixed(1)}%` : '0.0%';

  const inspectionKpis = [
    { label: 'Total Inspections', value: d.total_inspections, icon: FileCheck2, tone: 'text-cyan-400', to: '/admin/inspections' },
    { label: 'Passed Inspections', value: passed, icon: CheckCircle2, tone: 'text-emerald-400', to: '/admin/inspections' },
    { label: 'Failed Inspections', value: failed, icon: XCircle, tone: 'text-red-400', to: '/admin/inspections' },
    { label: 'Defect Rate', value: defectRate, icon: Percent, tone: 'text-amber-400', to: '/admin/inspections' },
  ];

  const adminOverview = [
    { label: 'Users', value: d.total_users, sub: `${d.active_users} active`, icon: Users, to: '/admin/users' },
    { label: 'Open Alerts', value: d.open_alerts, sub: 'Pending review', icon: Bell, to: '/admin/alerts' },
    { label: 'Audit Logs', value: d.audit_logs, sub: 'Verified entries', icon: ShieldCheck, to: '/admin/audit' },
  ];

  const daily = analyticsQuery.data?.daily_inspections ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-100">Overview</h1>
        <p className="text-xs text-slate-400 mt-0.5">Inspection results, user activity, and system status.</p>
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {inspectionKpis.map((card) => {
          const Icon = card.icon;
          return (
            <Link
              key={card.label}
              to={card.to}
              className="bg-[#0D1422] hover:bg-[#121B2D] border border-[#1E2B45] rounded-lg p-4 space-y-2 transition-colors"
            >
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>{card.label}</span>
                <Icon className={`w-4 h-4 ${card.tone}`} />
              </div>
              <div className="text-2xl font-bold font-mono text-slate-100">{card.value}</div>
            </Link>
          );
        })}
      </div>

      <div className="grid sm:grid-cols-3 gap-4">
        {adminOverview.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.label}
              to={item.to}
              className="bg-[#0D1422] hover:bg-[#121B2D] border border-[#1E2B45] rounded-lg p-4 flex items-center justify-between transition-colors"
            >
              <div>
                <div className="text-xs text-slate-400">{item.label}</div>
                <div className="text-xl font-bold font-mono text-slate-100 mt-1">{item.value}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">{item.sub}</div>
              </div>
              <Icon className="w-5 h-5 text-cyan-400 shrink-0" />
            </Link>
          );
        })}
      </div>

      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
        <h2 className="text-sm font-semibold text-slate-100">Inspection Trends</h2>
        {daily.length === 0 || daily.every((x) => x.passed === 0 && x.failed === 0 && x.hold === 0) ? (
          <EmptyDataPanel message="No inspection records yet." />
        ) : (
          <div className="h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={daily}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E2B45" />
                <XAxis dataKey="date" stroke="#64748B" fontSize={11} />
                <YAxis stroke="#64748B" fontSize={11} allowDecimals={false} />
                <Tooltip contentStyle={{ backgroundColor: '#0A101D', borderColor: '#253554', fontSize: '12px' }} />
                <Bar dataKey="passed" stackId="a" fill="#10B981" name="Passed" />
                <Bar dataKey="hold" stackId="a" fill="#F59E0B" name="Hold" />
                <Bar dataKey="failed" stackId="a" fill="#EF4444" name="Failed" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </div>
  );
};
