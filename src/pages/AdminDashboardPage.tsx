import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Bell, Cpu, Database, FileCheck2, Layers, ShieldCheck, UserCheck, Users } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice, StatusLabel } from '../components/ServiceState';

export const AdminDashboardPage: React.FC = () => {
  const dashQuery = useQuery({ queryKey: ['admin', 'dashboard'], queryFn: api.adminDashboard });
  const analyticsQuery = useQuery({ queryKey: ['admin', 'analytics'], queryFn: api.adminAnalytics });

  if (dashQuery.isLoading) return <LoadingStatePanel label="Loading administrator metrics..." />;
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

  const cards = [
    { label: 'Total Users', value: d.total_users, sub: `${d.active_users} active`, icon: Users, to: '/admin/users' },
    { label: 'Guest Sessions', value: d.guest_sessions, sub: 'Temporary isolated', icon: UserCheck, to: '/admin/guests' },
    { label: 'Total Inspections', value: d.total_inspections, sub: 'All accounts', icon: FileCheck2, to: '/admin/inspections' },
    { label: 'Datasets', value: d.total_datasets, sub: 'Stored manifests', icon: Database, to: '/admin/datasets' },
    { label: 'Training Jobs', value: d.training_jobs, sub: 'YOLO runs', icon: Cpu, to: '/admin/training' },
    { label: 'Model Versions', value: d.models_count, sub: d.active_model_version ?? 'No active model', icon: Layers, to: '/admin/models' },
    { label: 'Open Alerts', value: d.open_alerts, sub: 'Requires review', icon: Bell, to: '/admin/alerts' },
    { label: 'Audit Entries', value: d.audit_logs, sub: 'Hash-chained', icon: ShieldCheck, to: '/admin/audit' },
  ];

  const daily = analyticsQuery.data?.daily_inspections ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Administrator Overview</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Live database counts and operational metrics from FastAPI and Neon PostgreSQL.
          </p>
        </div>
        <StatusLabel
          tone={d.model_loaded ? 'green' : 'amber'}
          label={d.model_loaded ? `Model Active: ${d.active_model_version}` : 'No Vision Model Loaded'}
        />
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <Link
              key={card.label}
              to={card.to}
              className="bg-[#0D1422] hover:bg-[#121B2D] border border-[#1E2B45] rounded-lg p-4 space-y-2 transition-colors"
            >
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>{card.label}</span>
                <Icon className="w-4 h-4 text-cyan-400" />
              </div>
              <div className="text-2xl font-bold font-mono text-slate-100">{card.value}</div>
              <div className="text-[11px] font-mono text-slate-500 truncate">{card.sub}</div>
            </Link>
          );
        })}
      </div>

      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-100">Daily Inspections Trend</h2>
          {analyticsQuery.data && (
            <span className="text-xs font-mono text-slate-400">
              Guest scans total: {analyticsQuery.data.guest_scans_total}
            </span>
          )}
        </div>
        {daily.length === 0 ? (
          <EmptyDataPanel message="No inspection records exist in the database yet." />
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
