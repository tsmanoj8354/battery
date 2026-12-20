import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Search } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useStation } from '../context/StationContext';
import { downloadCsv, downloadJson } from '../utils/export';
import {
  EmptyDataPanel,
  ErrorStatePanel,
  LoadingStatePanel,
  ServiceStateNotice,
  StatusLabel,
} from '../components/ServiceState';

export const VerificationHistoryPage: React.FC = () => {
  const { backendOnline } = useStation();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const [page, setPage] = useState(1);

  const query = useQuery({
    queryKey: ['verification-history', search, status, page],
    queryFn: () =>
      api.listVerificationHistory({
        search: search || undefined,
        status: status === 'ALL' ? undefined : status,
        page,
        page_size: 20,
      }),
    enabled: backendOnline,
    retry: false,
  });

  const items = query.data?.items ?? [];

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-semibold text-slate-100">Verification History</h2>
        <p className="text-xs text-slate-400 mt-1">Paginated historical inspection records queried directly from PostgreSQL.</p>
      </div>

      {!backendOnline && <ServiceStateNotice onRetry={() => void query.refetch()} />}

      {backendOnline && query.isLoading && <LoadingStatePanel label="Loading verification history..." />}

      {backendOnline && query.isError && (
        <ErrorStatePanel message={parseApiError(query.error).message} onRetry={() => void query.refetch()} />
      )}

      {backendOnline && !query.isLoading && !query.isError && (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1E2B45] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-60">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                  placeholder="Search serial or operator..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#0A101D] border border-[#253554] rounded text-slate-100"
                />
              </div>
              <select
                value={status}
                onChange={(e) => { setStatus(e.target.value); setPage(1); }}
                className="px-2.5 py-1.5 text-xs bg-[#0A101D] border border-[#253554] rounded text-slate-200"
              >
                <option value="ALL">All Statuses</option>
                <option value="PASS">PASS</option>
                <option value="FAIL">FAIL</option>
                <option value="HOLD">HOLD</option>
              </select>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={items.length === 0}
                onClick={() =>
                  downloadCsv(
                    'battguard_verification_history.csv',
                    [
                      { key: 'battery_serial', label: 'Serial' },
                      { key: 'operator_id', label: 'Operator' },
                      { key: 'station_code', label: 'Station' },
                      { key: 'sop_version', label: 'SOP' },
                      { key: 'step_number', label: 'Step' },
                      { key: 'model_version', label: 'Model' },
                      { key: 'overall_status', label: 'Status' },
                      { key: 'created_at', label: 'Timestamp' },
                    ],
                    items as unknown as Record<string, unknown>[]
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs bg-[#121B2D] border border-[#253554] text-slate-200 rounded disabled:opacity-40"
              >
                <Download className="w-3 h-3" /> CSV
              </button>
              <button
                type="button"
                disabled={items.length === 0}
                onClick={() => downloadJson('battguard_verification_history.json', items)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs bg-[#121B2D] border border-[#253554] text-slate-200 rounded disabled:opacity-40"
              >
                <Download className="w-3 h-3" /> JSON
              </button>
            </div>
          </div>

          {items.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0A101D] text-slate-400 border-b border-[#1E2B45]">
                  <tr>
                    <th className="py-2.5 px-4">Serial</th>
                    <th className="py-2.5 px-4">Operator</th>
                    <th className="py-2.5 px-4">Station</th>
                    <th className="py-2.5 px-4">Step</th>
                    <th className="py-2.5 px-4">Model</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#162035]">
                  {items.map((r) => (
                    <tr key={r.id} className="hover:bg-[#121B2D]">
                      <td className="py-2.5 px-4 font-mono text-cyan-300">{r.battery_serial}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-300">{r.operator_id}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-400">{r.station_code}</td>
                      <td className="py-2.5 px-4 font-mono">{r.step_number}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-400">{r.model_version}</td>
                      <td className="py-2.5 px-4">
                        <StatusLabel tone={r.overall_status === 'PASS' ? 'green' : r.overall_status === 'HOLD' ? 'amber' : 'red'} label={r.overall_status} />
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-500">{new Date(r.created_at).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyDataPanel message="Historical verification runs will populate here as inspections complete." />
          )}
        </div>
      )}
    </div>
  );
};
