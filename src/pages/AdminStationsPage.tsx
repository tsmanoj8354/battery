import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Cpu, Radio } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const AdminStationsPage: React.FC = () => {
  const stationsQuery = useQuery({ queryKey: ['admin', 'stations'], queryFn: api.listStations });
  const workersQuery = useQuery({ queryKey: ['admin', 'workers'], queryFn: api.adminWorkers });

  if (stationsQuery.isLoading || workersQuery.isLoading) {
    return <LoadingStatePanel label="Loading stations and edge worker devices..." />;
  }
  if (stationsQuery.isError) {
    const parsed = parseApiError(stationsQuery.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void stationsQuery.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void stationsQuery.refetch()} />
    );
  }

  const stations = stationsQuery.data ?? [];
  const workers = workersQuery.data ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-100">Stations & Edge Workers</h1>
        <p className="text-xs text-slate-400 mt-0.5">Assembly inspection stations and registered AI worker nodes.</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
          <Radio className="w-4 h-4 text-cyan-400" />
          Inspection Stations
        </h2>
        {stations.length === 0 ? (
          <EmptyDataPanel message="No inspection stations are registered in PostgreSQL yet." />
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {stations.map((s) => (
              <div key={s.id} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-cyan-300">{s.code}</span>
                  <span className={`font-mono text-[11px] ${s.is_active ? 'text-emerald-400' : 'text-slate-500'}`}>
                    {s.is_active ? 'ACTIVE' : 'INACTIVE'}
                  </span>
                </div>
                <div className="font-medium text-slate-100">{s.name}</div>
                <div className="text-slate-400">Line: {s.line}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
          <Cpu className="w-4 h-4 text-cyan-400" />
          AI Worker Devices
        </h2>
        {workers.length === 0 ? (
          <EmptyDataPanel message="No remote AI worker devices have checked in yet." />
        ) : (
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] uppercase font-mono text-slate-400">
                <tr>
                  <th className="px-4 py-3">Device Code</th>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Last Heartbeat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#18233A]">
                {workers.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-3 font-mono text-cyan-300">{w.device_code}</td>
                    <td className="px-4 py-3 text-slate-200">{w.name}</td>
                    <td className="px-4 py-3 text-slate-400">{w.device_type}</td>
                    <td className="px-4 py-3 font-mono text-slate-300">{w.status}</td>
                    <td className="px-4 py-3 text-slate-400">
                      {w.last_heartbeat_at ? new Date(w.last_heartbeat_at).toLocaleString() : 'Never'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
