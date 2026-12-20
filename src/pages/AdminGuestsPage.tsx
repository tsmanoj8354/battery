import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { UserCheck } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const AdminGuestsPage: React.FC = () => {
  const query = useQuery({ queryKey: ['admin', 'guests'], queryFn: api.adminGuests });

  if (query.isLoading) return <LoadingStatePanel label="Loading anonymized guest activity..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const guests = query.data ?? [];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Guest Activity & Retention</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Anonymized temporary guest sessions only. Guest images are never attached to personal user records.
          </p>
        </div>
        <UserCheck className="w-5 h-5 text-cyan-400" />
      </div>

      {guests.length === 0 ? (
        <EmptyDataPanel message="No guest scanning sessions have been recorded yet." />
      ) : (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] uppercase font-mono text-slate-400">
              <tr>
                <th className="px-4 py-3">Session Ref</th>
                <th className="px-4 py-3">Scans Count</th>
                <th className="px-4 py-3">Last Scan</th>
                <th className="px-4 py-3">Expires At</th>
                <th className="px-4 py-3">Temp Cleanup</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#18233A]">
              {guests.map((g) => (
                <tr key={g.id}>
                  <td className="px-4 py-3 font-mono text-slate-300">{g.id.slice(0, 12)}…</td>
                  <td className="px-4 py-3 font-mono text-cyan-300">{g.scans_count}</td>
                  <td className="px-4 py-3 text-slate-400">
                    {g.last_scan_at ? new Date(g.last_scan_at).toLocaleString() : '—'}
                  </td>
                  <td className="px-4 py-3 text-slate-400">{new Date(g.expires_at).toLocaleString()}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        g.temp_files_cleaned ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {g.temp_files_cleaned ? 'CLEANED' : 'ACTIVE / PENDING'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
