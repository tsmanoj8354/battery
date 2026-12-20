import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, parseApiError } from '../services/api';
import { useStation } from '../context/StationContext';
import {
  EmptyDataPanel,
  ErrorStatePanel,
  LoadingStatePanel,
  ServiceStateNotice,
  StatusLabel,
} from '../components/ServiceState';

export const AssemblyVerificationPage: React.FC = () => {
  const { batterySerial, backendOnline } = useStation();
  const [search, setSearch] = useState('');

  const historyQuery = useQuery({
    queryKey: ['verification-latest', batterySerial, search],
    queryFn: () =>
      api.listVerificationHistory({
        search: search || batterySerial || undefined,
        page: 1,
        page_size: 25,
      }),
    enabled: backendOnline,
    retry: false,
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold text-slate-100">Assembly Verification</h2>
          <p className="text-xs text-slate-400 mt-1">
            Displays database-persisted component checks, ArUco-calibrated orientation angles, and verification states for each serialized unit.
          </p>
        </div>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by battery serial..."
          className="px-3 py-1.5 text-xs font-mono bg-[#0D1422] border border-[#253554] rounded-md text-slate-100"
        />
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Connect the FastAPI + PostgreSQL backend to query real inspection verification records."
          onRetry={() => void historyQuery.refetch()}
        />
      )}

      {backendOnline && historyQuery.isLoading && (
        <LoadingStatePanel label="Loading verification records..." />
      )}

      {backendOnline && historyQuery.isError && (
        <ErrorStatePanel
          message={parseApiError(historyQuery.error).message}
          onRetry={() => void historyQuery.refetch()}
        />
      )}

      {backendOnline && !historyQuery.isLoading && !historyQuery.isError && (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          {historyQuery.data && historyQuery.data.items.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0A101D] text-slate-400 border-b border-[#1E2B45]">
                  <tr>
                    <th className="py-3 px-4">Battery Serial</th>
                    <th className="py-3 px-4">Station</th>
                    <th className="py-3 px-4">SOP Version</th>
                    <th className="py-3 px-4 text-right">Step</th>
                    <th className="py-3 px-4">Model</th>
                    <th className="py-3 px-4 text-right">Detections</th>
                    <th className="py-3 px-4 text-right">Avg Conf.</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#162035]">
                  {historyQuery.data.items.map((r) => (
                    <tr key={r.id} className="hover:bg-[#121B2D]">
                      <td className="py-2.5 px-4 font-mono text-cyan-300">{r.battery_serial}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-300">{r.station_code}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-400">{r.sop_version}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-right">{r.step_number}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-400">{r.model_version}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-right">{r.detections_count}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-right">
                        {r.avg_confidence != null ? `${(r.avg_confidence * 100).toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-2.5 px-4">
                        <StatusLabel
                          tone={r.overall_status === 'PASS' ? 'green' : r.overall_status === 'HOLD' ? 'amber' : 'red'}
                          label={r.overall_status}
                        />
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-500">{new Date(r.created_at).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyDataPanel
              message="Run an inspection frame through Live Inspection to generate verified records in PostgreSQL."
            />
          )}
        </div>
      )}
    </div>
  );
};
