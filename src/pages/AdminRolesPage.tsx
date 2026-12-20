import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const AdminRolesPage: React.FC = () => {
  const query = useQuery({ queryKey: ['admin', 'roles'], queryFn: api.adminRoles });

  if (query.isLoading) return <LoadingStatePanel label="Loading roles and permissions..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const roles = query.data ?? [];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Roles & Permissions</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Backend-enforced role matrix loaded directly from PostgreSQL role and permission tables.
          </p>
        </div>
        <KeyRound className="w-5 h-5 text-cyan-400" />
      </div>

      {roles.length === 0 ? (
        <EmptyDataPanel message="No roles configured in the database." />
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {roles.map((role) => (
            <div key={role.id} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-[#1E2B45] pb-2.5">
                <h2 className="text-sm font-semibold text-slate-100">{role.name}</h2>
                <span className="font-mono text-[11px] text-cyan-300">
                  {role.permissions.length} / {role.total_system_permissions} perms
                </span>
              </div>
              {role.description && <p className="text-slate-400">{role.description}</p>}
              <div className="flex flex-wrap gap-1.5">
                {role.permissions.length === 0 ? (
                  <span className="text-slate-500">No explicit permissions assigned.</span>
                ) : (
                  role.permissions.map((perm) => (
                    <span
                      key={perm}
                      className="px-2 py-0.5 font-mono text-[11px] bg-[#0A101D] border border-[#253554] text-slate-300 rounded"
                    >
                      {perm}
                    </span>
                  ))
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
