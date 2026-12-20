import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff, ShieldCheck, Terminal } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getApiBaseUrl, parseApiError } from '../services/api';

export const AdminLoginPage: React.FC = () => {
  const { authBackendOnline, authError, adminConfigured, adminMfaRequired, adminLogin, refreshAuthStatus } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await adminLogin(email.trim().toLowerCase(), password, mfaCode.trim() || undefined, rememberMe);
      navigate('/admin/dashboard', { replace: true });
    } catch (err) {
      setError(parseApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md bg-[#0D1422] border border-amber-500/35 rounded-lg p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-md bg-amber-500/15 border border-amber-500/35 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-amber-400" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-100">Administrator Login</h1>
            <p className="text-xs text-slate-400">
              Restricted to Administrator accounts. All login attempts are recorded in the audit log.
            </p>
          </div>
        </div>

        {!authBackendOnline && (
          <div className="p-3 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 space-y-1.5">
            <div className="flex items-center gap-2 font-semibold">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>BACKEND DISCONNECTED</span>
            </div>
            <p className="text-amber-100/80">{authError ?? `Cannot reach ${getApiBaseUrl()}/auth/status.`}</p>
            <button
              type="button"
              onClick={() => void refreshAuthStatus()}
              className="px-2.5 py-1 bg-amber-400 text-slate-950 font-medium rounded"
            >
              Retry
            </button>
          </div>
        )}

        {authBackendOnline && !adminConfigured && (
          <div className="p-3.5 rounded-md bg-[#0A101D] border border-cyan-500/35 text-xs text-slate-300 space-y-2">
            <div className="flex items-center gap-2 font-semibold text-cyan-300">
              <Terminal className="w-4 h-4" />
              No Administrator Provisioned Yet
            </div>
            <p className="text-[11px] leading-relaxed text-slate-400">
              For security, no default password exists. Provision your first administrator on the backend host using:
            </p>
            <pre className="p-2 rounded bg-[#070B14] border border-[#1E2B45] font-mono text-[11px] text-cyan-300 overflow-x-auto">
              python -m app.cli create-admin
            </pre>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Administrator Email</label>
            <input
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Password</label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 pr-9 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label="Toggle password visibility"
                className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-100"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">
              Authenticator Code (TOTP) {adminMfaRequired ? '*' : '(if enabled)'}
            </label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              required={adminMfaRequired}
              placeholder="6-digit code"
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
              className="w-full px-3 py-2 font-mono tracking-widest bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>

          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="rounded border-[#253554] bg-[#0A101D] text-amber-400"
            />
            <span>Keep admin session active on this trusted device</span>
          </label>

          {error && <p className="text-red-400">{error}</p>}

          <button
            type="submit"
            disabled={submitting || !authBackendOnline}
            className="w-full py-2.5 px-4 font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 disabled:opacity-40 rounded-md transition-colors"
          >
            {submitting ? 'Verifying Credentials...' : 'Sign In as Administrator'}
          </button>
        </form>

        <div className="text-xs text-slate-400 text-center border-t border-[#1E2B45] pt-4">
          Standard user account?{' '}
          <Link to="/login" className="text-cyan-400 hover:text-cyan-300 font-medium">
            Use User Login
          </Link>
        </div>
      </div>
    </div>
  );
};
