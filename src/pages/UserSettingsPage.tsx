import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api, parseApiError } from '../services/api';

export const UserSettingsPage: React.FC = () => {
  const { user, logout, refreshUserProfile } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const startMfaSetup = async () => {
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      const res = await api.mfaSetup();
      setMfaSetup(res);
    } catch (err) {
      const msg = parseApiError(err).message;
      setError(msg);
      pushToast({ title: 'MFA setup failed', tone: 'error', description: msg });
    } finally {
      setBusy(false);
    }
  };

  const enableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.mfaEnable(code.trim());
      setMfaSetup(null);
      setCode('');
      setMessage('Two-factor authentication is enabled.');
      pushToast({ title: 'Two-factor authentication enabled', tone: 'success' });
      await refreshUserProfile();
    } catch (err) {
      const msg = parseApiError(err).message;
      setError(msg);
      pushToast({ title: 'Invalid authenticator code', tone: 'error', description: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-100">Account Settings</h1>
        <p className="text-xs text-slate-400 mt-0.5">Manage security and session preferences.</p>
      </div>

      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4 text-xs">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <ShieldCheck className="w-4 h-4 text-cyan-400" />
              Two-Factor Authentication
            </div>
            <p className="text-slate-400 leading-relaxed">
              Add an authenticator code requirement when signing in.
            </p>
          </div>
          <span
            className={`font-mono text-[11px] font-semibold shrink-0 ${
              user?.mfa_enabled ? 'text-emerald-400' : 'text-slate-400'
            }`}
          >
            {user?.mfa_enabled ? 'ENABLED' : 'OFF'}
          </span>
        </div>

        {!user?.mfa_enabled && !mfaSetup && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void startMfaSetup()}
            className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
          >
            <KeyRound className="w-3.5 h-3.5" />
            Set Up Authenticator
          </button>
        )}

        {mfaSetup && (
          <form onSubmit={enableMfa} className="space-y-3 p-4 bg-[#0A101D] border border-[#253554] rounded-md">
            <div className="space-y-1">
              <div className="text-slate-300 font-medium">1. Add this setup key to your authenticator app:</div>
              <div className="p-2 bg-[#070B14] border border-[#1E2B45] rounded font-mono text-cyan-300 select-all break-all">
                {mfaSetup.secret}
              </div>
            </div>
            <div>
              <label className="block text-slate-300 font-medium mb-1">2. Enter the 6-digit code:</label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                className="w-40 px-3 py-2 font-mono tracking-widest bg-[#070B14] border border-[#253554] rounded text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={busy || code.length !== 6}
              className="px-4 py-2 font-semibold text-slate-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 rounded"
            >
              Verify & Enable
            </button>
          </form>
        )}

        {message && (
          <div className="flex items-center gap-1.5 text-emerald-400">
            <CheckCircle2 className="w-4 h-4" />
            {message}
          </div>
        )}
        {error && <p className="text-red-400">{error}</p>}
      </div>

      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 flex items-center justify-between gap-4 text-xs">
        <div>
          <div className="text-sm font-semibold text-slate-100">Sign Out</div>
          <p className="text-slate-400 mt-0.5">End your current session on this device.</p>
        </div>
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="inline-flex items-center gap-1.5 px-4 py-2 font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-md"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </div>
  );
};
