import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import type { UserRole } from '../types/battguard';
import {
  EmptyDataPanel,
  ErrorStatePanel,
  LoadingStatePanel,
  ServiceStateNotice,
  StatusLabel,
} from '../components/ServiceState';

const ROLES: UserRole[] = [
  'Administrator',
  'AI Engineer',
  'Quality Inspector',
  'Technician',
  'Auditor',
];

export const UserManagementPage: React.FC = () => {
  const { backendOnline } = useStation();
  const { can } = useAuth();
  const qc = useQueryClient();

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [operatorCode, setOperatorCode] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('Technician');
  const [msg, setMsg] = useState<string | null>(null);

  const usersQuery = useQuery({
    queryKey: ['users'],
    queryFn: api.listUsers,
    enabled: backendOnline && can('users:manage'),
    retry: false,
  });

  const createMut = useMutation({
    mutationFn: api.createUser,
    onSuccess: () => {
      setEmail('');
      setFullName('');
      setOperatorCode('');
      setPassword('');
      setMsg('User created successfully.');
      void qc.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => setMsg(parseApiError(err).message),
  });

  const roleMut = useMutation({
    mutationFn: ({ id, nextRole }: { id: string; nextRole: UserRole }) => api.updateUserRole(id, nextRole),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['users'] }),
    onError: (err) => setMsg(parseApiError(err).message),
  });

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-semibold text-slate-100">User Management & RBAC</h2>
        <p className="text-xs text-slate-400 mt-1">
          Administrator-controlled accounts with server-side bcrypt/Argon2 password hashing and role-based access enforcement.
        </p>
      </div>

      {!backendOnline && <ServiceStateNotice onRetry={() => void usersQuery.refetch()} />}

      {backendOnline && !can('users:manage') && (
        <EmptyDataPanel
          title="Administrator Role Required"
          message="Sign in as an Administrator to manage user accounts, operator codes, and RBAC permissions."
        />
      )}

      {msg && (
        <div className="px-4 py-2.5 rounded bg-[#0D1422] border border-cyan-500/30 text-xs text-cyan-200">{msg}</div>
      )}

      {backendOnline && can('users:manage') && (
        <div className="space-y-4">
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
            <input type="text" placeholder="Full Name" value={fullName} onChange={(e) => setFullName(e.target.value)} className="px-2.5 py-2 bg-[#0A101D] border border-[#253554] rounded text-slate-100" />
            <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} className="px-2.5 py-2 bg-[#0A101D] border border-[#253554] rounded text-slate-100" />
            <input type="text" placeholder="OP Code" value={operatorCode} onChange={(e) => setOperatorCode(e.target.value)} className="px-2.5 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100" />
            <input type="password" placeholder="Password (min 10)" value={password} onChange={(e) => setPassword(e.target.value)} className="px-2.5 py-2 bg-[#0A101D] border border-[#253554] rounded text-slate-100" />
            <select value={role} onChange={(e) => setRole(e.target.value as UserRole)} className="px-2.5 py-2 bg-[#0A101D] border border-[#253554] rounded text-slate-100">
              {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <button
              type="button"
              onClick={() => createMut.mutate({ email, full_name: fullName, operator_code: operatorCode.toUpperCase(), role, password })}
              className="inline-flex items-center justify-center gap-1 px-3 py-2 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded"
            >
              <Plus className="w-3.5 h-3.5" /> Add User
            </button>
          </div>

          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
            {usersQuery.isLoading ? (
              <LoadingStatePanel label="Loading operator directory..." />
            ) : usersQuery.isError ? (
              <div className="p-4">
                <ErrorStatePanel
                  message={parseApiError(usersQuery.error).message}
                  onRetry={() => void usersQuery.refetch()}
                />
              </div>
            ) : usersQuery.data && usersQuery.data.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0A101D] text-slate-400 border-b border-[#1E2B45]">
                    <tr>
                      <th className="py-2.5 px-4">Operator</th>
                      <th className="py-2.5 px-4">Name</th>
                      <th className="py-2.5 px-4">Email</th>
                      <th className="py-2.5 px-4">Role</th>
                      <th className="py-2.5 px-4">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#162035]">
                    {usersQuery.data.map((u) => (
                      <tr key={u.id}>
                        <td className="py-2.5 px-4 font-mono text-cyan-300">{u.operator_code}</td>
                        <td className="py-2.5 px-4 text-slate-100">{u.full_name}</td>
                        <td className="py-2.5 px-4 text-slate-400">{u.email}</td>
                        <td className="py-2.5 px-4">
                          <select
                            value={u.role}
                            onChange={(e) => roleMut.mutate({ id: u.id, nextRole: e.target.value as UserRole })}
                            className="px-2 py-1 bg-[#0A101D] border border-[#253554] rounded text-slate-200"
                          >
                            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                          </select>
                        </td>
                        <td className="py-2.5 px-4">
                          <StatusLabel tone={u.is_active ? 'green' : 'red'} label={u.is_active ? 'Active' : 'Disabled'} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-4">
                <EmptyDataPanel message="No operator accounts found in PostgreSQL." />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
