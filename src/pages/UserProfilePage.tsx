import React, { useEffect, useState } from 'react';
import { CheckCircle2, Save, UserCircle2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, parseApiError } from '../services/api';

export const UserProfilePage: React.FC = () => {
  const { user, refreshUserProfile } = useAuth();
  const [fullName, setFullName] = useState(user?.full_name ?? '');
  const [organization, setOrganization] = useState(user?.organization ?? '');
  const [employeeId, setEmployeeId] = useState(user?.employee_id ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (user) {
      setFullName(user.full_name);
      setOrganization(user.organization ?? '');
      setEmployeeId(user.employee_id ?? '');
    }
  }, [user]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await api.updateUserProfile({
        full_name: fullName.trim(),
        organization: organization.trim() || undefined,
        employee_id: employeeId.trim() || undefined,
      });
      await refreshUserProfile();
      setSaved(true);
    } catch (err) {
      setError(parseApiError(err).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-5">
      <div className="flex items-center gap-3">
        <UserCircle2 className="w-6 h-6 text-cyan-400" />
        <div>
          <h1 className="text-xl font-semibold text-slate-100">My Profile</h1>
          <p className="text-xs text-slate-400">Update your personal contact and organization metadata.</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4 text-xs">
        <div className="grid sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label className="block text-slate-400 mb-1">Email Address (read-only)</label>
            <input
              type="email"
              readOnly
              value={user?.email ?? ''}
              className="w-full px-3 py-2 bg-[#070B14] border border-[#1E2B45] rounded-md text-slate-400 cursor-not-allowed"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-slate-400 mb-1">Full Name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Organization</label>
            <input
              type="text"
              value={organization}
              onChange={(e) => setOrganization(e.target.value)}
              className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Employee ID</label>
            <input
              type="text"
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              className="w-full px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Role</label>
            <div className="px-3 py-2 font-mono bg-[#070B14] border border-[#1E2B45] rounded-md text-cyan-300">
              {user?.role}
            </div>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Operator Code</label>
            <div className="px-3 py-2 font-mono bg-[#070B14] border border-[#1E2B45] rounded-md text-slate-300">
              {user?.operator_code}
            </div>
          </div>
        </div>

        {error && <p className="text-red-400">{error}</p>}
        {saved && (
          <div className="flex items-center gap-1.5 text-emerald-400">
            <CheckCircle2 className="w-4 h-4" />
            Profile saved successfully.
          </div>
        )}

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? 'Saving...' : 'Save Changes'}
        </button>
      </form>
    </div>
  );
};
