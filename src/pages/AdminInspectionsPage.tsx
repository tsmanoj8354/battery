import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileCheck2 } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const AdminInspectionsPage: React.FC = () => {
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ['admin', 'inspections', page],
    queryFn: () => api.adminInspections({ page, page_size: 25 }),
  });

  if (query.isLoading) return <LoadingStatePanel label="Loading system-wide inspections..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 25));

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">All Inspections</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            System-wide inspection records across registered users and operator stations. Guest scans remain isolated.
          </p>
        </div>
        <FileCheck2 className="w-5 h-5 text-cyan-400" />
      </div>

      {items.length === 0 ? (
        <EmptyDataPanel message="No saved inspections exist in the database yet." />
      ) : (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] uppercase font-mono text-slate-400">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Battery Serial</th>
                  <th className="px-4 py-3">Verdict</th>
                  <th className="px-4 py-3">Polarity</th>
                  <th className="px-4 py-3">Orientation</th>
                  <th className="px-4 py-3">Model</th>
                  <th className="px-4 py-3">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#18233A]">
                {items.map((item) => (
                  <tr key={item.id}>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-300">
                      {new Date(item.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-200">{item.battery_serial ?? '—'}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`font-mono font-semibold ${
                          item.overall_status === 'PASS'
                            ? 'text-emerald-400'
                            : item.overall_status === 'FAIL'
                              ? 'text-red-400'
                              : 'text-amber-400'
                        }`}
                      >
                        {item.overall_status}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-400">{item.polarity_status ?? '—'}</td>
                    <td className="px-4 py-3 font-mono text-slate-400">{item.orientation_summary ?? '—'}</td>
                    <td className="px-4 py-3 font-mono text-slate-400">{item.model_version ?? '—'}</td>
                    <td className="px-4 py-3 font-mono text-slate-400">{item.inference_ms.toFixed(1)} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-3 border-t border-[#1E2B45] flex items-center justify-between text-xs text-slate-400">
            <span>
              Page {page} of {totalPages} ({total} records)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-3 py-1 bg-[#121B2D] border border-[#253554] rounded disabled:opacity-40"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1 bg-[#121B2D] border border-[#253554] rounded disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
