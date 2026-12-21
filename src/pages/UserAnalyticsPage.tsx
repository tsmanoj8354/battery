import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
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
import { Activity, Clock, FileCheck2, Layers, Percent } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const UserAnalyticsPage: React.FC = () => {
  const dashQuery = useQuery({
    queryKey: ['user', 'dashboard'],
    queryFn: api.userDashboard,
  });

  const inspectionsQuery = useQuery({
    queryKey: ['user', 'inspections', 'analytics'],
    queryFn: () => api.userInspections({ page: 1, page_size: 100 }),
  });

  if (dashQuery.isLoading || inspectionsQuery.isLoading) {
    return <LoadingStatePanel label="Loading inspection analytics..." />;
  }

  const err = dashQuery.error ?? inspectionsQuery.error;
  if (err) {
    const parsed = parseApiError(err);
    return parsed.isNetworkError ? (
      <ServiceStateNotice
        onRetry={() => {
          void dashQuery.refetch();
          void inspectionsQuery.refetch();
        }}
      />
    ) : (
      <ErrorStatePanel
        message={parsed.message}
        onRetry={() => {
          void dashQuery.refetch();
          void inspectionsQuery.refetch();
        }}
      />
    );
  }

  const dash = dashQuery.data;
  const items = inspectionsQuery.data?.items ?? [];

  const totalScans = dash?.total_scans ?? 0;
  const passed = dash?.successful_inspections ?? 0;
  const failed = dash?.failed_inspections ?? 0;
  const hold = dash?.hold_inspections ?? Math.max(0, totalScans - passed - failed);

  const passYield = totalScans > 0 ? `${((passed / totalScans) * 100).toFixed(1)}%` : '0.0%';

  const totalDetections = useMemo(
    () => items.reduce((acc, item) => acc + (item.detections_count ?? 0), 0),
    [items]
  );

  const avgLatencyMs = useMemo(() => {
    const valid = items.map((i) => i.inference_ms).filter((ms) => Number.isFinite(ms) && ms > 0);
    if (valid.length === 0) return null;
    return Math.round(valid.reduce((a, b) => a + b, 0) / valid.length);
  }, [items]);

  const avgConfidencePct = useMemo(() => {
    const valid = items
      .map((i) => i.avg_confidence)
      .filter((c): c is number => typeof c === 'number' && Number.isFinite(c) && c > 0);
    if (valid.length === 0) return null;
    return `${((valid.reduce((a, b) => a + b, 0) / valid.length) * 100).toFixed(1)}%`;
  }, [items]);

  const distributionData = useMemo(
    () =>
      [
        { name: 'Passed (PASS)', value: passed, color: '#10B981' },
        { name: 'Defects (FAIL)', value: failed, color: '#EF4444' },
        { name: 'Review (HOLD)', value: hold, color: '#F59E0B' },
      ].filter((d) => d.value > 0),
    [failed, hold, passed]
  );

  const sourceBreakdown = useMemo(() => {
    const map = new Map<string, { source: string; count: number; defects: number; latencySum: number }>();
    for (const item of items) {
      const key = item.source_mode || 'Upload & Scan';
      const cur = map.get(key) ?? { source: key, count: 0, defects: 0, latencySum: 0 };
      cur.count += 1;
      cur.defects += item.defect_count ?? 0;
      cur.latencySum += Number.isFinite(item.inference_ms) ? item.inference_ms : 0;
      map.set(key, cur);
    }
    return [...map.values()].map((row) => ({
      source: row.source,
      count: row.count,
      defects: row.defects,
      avgMs: row.count > 0 ? Math.round(row.latencySum / row.count) : 0,
    }));
  }, [items]);

  const packSummary = useMemo(() => {
    const packs = new Map<
      string,
      { serial: string; scans: number; fails: number; holds: number; lastSeen: string }
    >();
    for (const item of items) {
      const serial = item.battery_serial || `ID-${item.id.slice(0, 8)}`;
      const cur = packs.get(serial) ?? {
        serial,
        scans: 0,
        fails: 0,
        holds: 0,
        lastSeen: item.created_at,
      };
      cur.scans += 1;
      if (item.overall_status === 'FAIL') cur.fails += 1;
      if (item.overall_status === 'HOLD') cur.holds += 1;
      if (new Date(item.created_at).getTime() > new Date(cur.lastSeen).getTime()) {
        cur.lastSeen = item.created_at;
      }
      packs.set(serial, cur);
    }
    return [...packs.values()].sort((a, b) => b.scans - a.scans).slice(0, 10);
  }, [items]);

  const trends = dash?.trends ?? [];
  const hasTrendData = trends.some((t) => t.passed > 0 || t.failed > 0 || t.hold > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Inspection Analytics</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Real inspection yield, component volume, latency, and defect breakdown from Neon PostgreSQL records.
          </p>
        </div>
        <Link
          to="/user/inspections"
          className="px-3 py-1.5 text-xs font-medium text-cyan-300 bg-[#0D1422] border border-[#1E2B45] hover:border-cyan-500/40 rounded-md whitespace-nowrap"
        >
          Browse Inspection Records
        </Link>
      </div>

      {/* 4 KPI Strip */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Pass Yield</span>
            <Percent className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-100">{passYield}</div>
          <div className="text-[11px] font-mono text-slate-500 tabular-nums">
            {passed} passed of {totalScans} total
          </div>
        </div>

        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Logged Components</span>
            <Layers className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-100">{totalDetections}</div>
          <div className="text-[11px] font-mono text-slate-500 tabular-nums">
            Across latest {items.length} scans
          </div>
        </div>

        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Mean AI Latency</span>
            <Clock className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-100">
            {avgLatencyMs !== null ? `${avgLatencyMs} ms` : '—'}
          </div>
          <div className="text-[11px] font-mono text-slate-500">Groq Vision inference duration</div>
        </div>

        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Mean Confidence</span>
            <Activity className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-100">
            {avgConfidencePct ?? 'N/A'}
          </div>
          <div className="text-[11px] font-mono text-slate-500">Reported model certainty</div>
        </div>
      </div>

      {/* Main Analytics Charts */}
      <div className="grid lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">14-Day Inspection Throughput</h2>
            <span className="text-[11px] font-mono text-slate-500">PASS / HOLD / FAIL</span>
          </div>
          {!hasTrendData ? (
            <EmptyDataPanel message="No inspection trend records logged in the past 14 days." />
          ) : (
            <div className="h-[280px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trends}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E2B45" />
                  <XAxis dataKey="date" stroke="#64748B" fontSize={11} />
                  <YAxis stroke="#64748B" fontSize={11} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#0A101D', borderColor: '#253554', fontSize: '12px' }}
                  />
                  <Area type="monotone" dataKey="passed" stackId="1" stroke="#10B981" fill="#10B981" fillOpacity={0.28} name="Passed" />
                  <Area type="monotone" dataKey="hold" stackId="1" stroke="#F59E0B" fill="#F59E0B" fillOpacity={0.28} name="Needs Review" />
                  <Area type="monotone" dataKey="failed" stackId="1" stroke="#EF4444" fill="#EF4444" fillOpacity={0.32} name="Defects" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="lg:col-span-4 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">Outcome Distribution</h2>
          {distributionData.length === 0 ? (
            <EmptyDataPanel message="Run an inspection to generate outcome distribution." />
          ) : (
            <>
              <div className="h-[200px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={distributionData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={80}
                      paddingAngle={3}
                    >
                      {distributionData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0A101D', borderColor: '#253554', fontSize: '12px' }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-1.5 text-xs font-mono tabular-nums">
                {distributionData.map((d) => (
                  <div key={d.name} className="flex items-center justify-between text-slate-300">
                    <span className="inline-flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: d.color }} />
                      {d.name}
                    </span>
                    <span>{d.value}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Bottom Source & Pack Breakdown */}
      <div className="grid lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">Pipeline Source Breakdown</h2>
          {sourceBreakdown.length === 0 ? (
            <EmptyDataPanel message="No inspection source breakdown available yet." />
          ) : (
            <div className="h-[220px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={sourceBreakdown}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E2B45" />
                  <XAxis dataKey="source" stroke="#64748B" fontSize={11} />
                  <YAxis stroke="#64748B" fontSize={11} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#0A101D', borderColor: '#253554', fontSize: '12px' }}
                  />
                  <Bar dataKey="count" fill="#06B6D4" name="Total Scans" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="defects" fill="#EF4444" name="Defect Records" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="lg:col-span-7 bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#1E2B45] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-slate-100">Inspected Battery Packs</h2>
            </div>
            <span className="text-[11px] font-mono text-slate-500">Top {packSummary.length}</span>
          </div>

          {packSummary.length === 0 ? (
            <div className="p-6">
              <EmptyDataPanel message="No battery pack serials logged yet." />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] font-mono text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">Battery ID</th>
                    <th className="px-4 py-2.5 text-right">Scans</th>
                    <th className="px-4 py-2.5 text-right">Fails</th>
                    <th className="px-4 py-2.5 text-right">Holds</th>
                    <th className="px-4 py-2.5 text-right">Last Inspected</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#18233A] font-mono tabular-nums">
                  {packSummary.map((p) => (
                    <tr key={p.serial} className="hover:bg-[#111A2C]">
                      <td className="px-4 py-2.5 text-cyan-300">{p.serial}</td>
                      <td className="px-4 py-2.5 text-right text-slate-200">{p.scans}</td>
                      <td className={`px-4 py-2.5 text-right ${p.fails > 0 ? 'text-red-400 font-semibold' : 'text-slate-400'}`}>
                        {p.fails}
                      </td>
                      <td className={`px-4 py-2.5 text-right ${p.holds > 0 ? 'text-amber-400' : 'text-slate-400'}`}>
                        {p.holds}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-400 whitespace-nowrap">
                        {new Date(p.lastSeen).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
