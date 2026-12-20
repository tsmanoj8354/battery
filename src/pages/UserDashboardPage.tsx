import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Camera, CheckCircle2, FileCheck2, FileText, Image as ImageIcon, UploadCloud, XCircle } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const UserDashboardPage: React.FC = () => {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ['user', 'dashboard'],
    queryFn: api.userDashboard,
  });

  if (query.isLoading) return <LoadingStatePanel label="Loading your personal dashboard..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const data = query.data;
  if (!data) return null;

  const kpis = [
    { label: 'Total Scans', value: data.total_scans, icon: FileCheck2, tone: 'text-cyan-400' },
    { label: 'Passed Inspections', value: data.successful_inspections, icon: CheckCircle2, tone: 'text-emerald-400' },
    { label: 'Failed Inspections', value: data.failed_inspections, icon: XCircle, tone: 'text-red-400' },
    { label: 'Saved Photos', value: data.photos_count, icon: ImageIcon, tone: 'text-sky-400' },
    { label: 'PDF Reports', value: data.reports_count, icon: FileText, tone: 'text-amber-400' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Welcome back, {user?.full_name}</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Personal inspection summary, private photo storage, and downloadable PDF verification reports.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <Link
            to="/user/scan"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md"
          >
            <Camera className="w-3.5 h-3.5" />
            Live Scan
          </Link>
          <Link
            to="/user/scan?mode=upload"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#121B2D] border border-[#253554] rounded-md"
          >
            <UploadCloud className="w-3.5 h-3.5 text-cyan-400" />
            Upload & Scan
          </Link>
        </div>
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div key={kpi.label} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>{kpi.label}</span>
                <Icon className={`w-4 h-4 ${kpi.tone}`} />
              </div>
              <div className="text-2xl font-bold font-mono text-slate-100">{kpi.value}</div>
            </div>
          );
        })}
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">My Inspection Trend</h2>
          {data.trends.length === 0 ? (
            <EmptyDataPanel message="Run your first authenticated battery scan to populate your personal inspection trend chart." />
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
                  <Bar dataKey="hold" stackId="a" fill="#F59E0B" name="Hold" />
                  <Bar dataKey="failed" stackId="a" fill="#EF4444" name="Failed" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">Recent Scans</h2>
            <Link to="/user/inspections" className="text-xs text-cyan-400 hover:text-cyan-300">
              View All
            </Link>
          </div>
          {data.recent_scans.length === 0 ? (
            <EmptyDataPanel message="No personal scans have been saved to your account yet." />
          ) : (
            <div className="divide-y divide-[#18233A] border border-[#1E2B45] rounded-md overflow-hidden text-xs">
              {data.recent_scans.map((scan) => (
                <div key={scan.id} className="p-3 bg-[#0A101D] flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-slate-200 truncate">
                      {scan.battery_serial ?? 'Unspecified Serial'}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {new Date(scan.created_at).toLocaleString()} · {scan.inference_ms.toFixed(1)} ms
                    </div>
                  </div>
                  <span
                    className={`font-mono font-semibold text-[11px] ${
                      scan.overall_status === 'PASS'
                        ? 'text-emerald-400'
                        : scan.overall_status === 'FAIL'
                          ? 'text-red-400'
                          : 'text-amber-400'
                    }`}
                  >
                    {scan.overall_status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
