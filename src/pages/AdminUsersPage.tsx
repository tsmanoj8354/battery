import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, Users } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';
import type { UserRole } from '../types/battguard';

const ROLES: UserRole[] = ['User', 'Technician', 'Quality Inspector', 'AI Engineer', 'Auditor', 'Administrator'];

export const AdminUsersPage: React.FC = () => {
  const [search, setSearch] = useState('');
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['admin', 'users', search],
    queryFn: () => api.adminUsers(search.trim() || undefined),
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) => api.adminUpdateUserStatus(id, is_active),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });

  const roleMutation = useMutation({
    mutationFn: ({ id, role }: { id: string; role: UserRole }) => api.adminUpdateUserRole(id, role),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });

  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const users = query.data ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">User Management</h1>
          <p className="text-xs text-slate-400 mt-0.5">Search accounts, manage active status, and assign RBAC roles.</p>
        </div>
        <div className="relative min-w-[240px]">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
          <input
            type="text"
            placeholder="Search name or email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#0D1422] border border-[#253554] rounded-md text-slate-100"
          />
        </div>
      </div>

      {(statusMutation.isError || roleMutation.isError) && (
        <ErrorStatePanel message={parseApiError(statusMutation.error ?? roleMutation.error).message} />
      )}

      {query.isLoading ? (
        <LoadingStatePanel label="Loading users..." />
      ) : users.length === 0 ? (
        <EmptyDataPanel message="No registered users match your current filter." />
      ) : (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] uppercase font-mono text-slate-400">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Organization</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">MFA</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Toggle Active</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#18233A]">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-[#111A2C]">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-200 flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-slate-500" />
                      {u.full_name}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">{u.email}</div>
                  </td>
                  <td className="px-4 py-3 text-slate-400">{u.organization ?? '—'}</td>
                  <td className="px-4 py-3">
                    <select
                      value={u.role}
                      disabled={roleMutation.isPending}
                      onChange={(e) => roleMutation.mutate({ id: u.id, role: e.target.value as UserRole })}
                      className="px-2 py-1 text-xs font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100"
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-400">
                    {u.mfa_enabled ? <span className="text-emerald-400">Enabled</span> : 'Off'}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`font-mono text-[11px] font-semibold ${u.is_active ? 'text-emerald-400' : 'text-red-400'}`}>
                      {u.is_active ? 'ACTIVE' : 'DISABLED'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      disabled={statusMutation.isPending}
                      onClick={() => statusMutation.mutate({ id: u.id, is_active: !u.is_active })}
                      className={`px-3 py-1 text-[11px] font-medium rounded border ${
                        u.is_active
                          ? 'text-red-300 bg-red-500/10 border-red-500/30 hover:bg-red-500/20'
                          : 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30 hover:bg-emerald-500/20'
                      }`}
                    >
                      {u.is_active ? 'Deactivate' : 'Activate'}
                    </button>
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
