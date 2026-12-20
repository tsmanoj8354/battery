import React, { useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Activity, AlertCircle, CheckCircle2, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getApiBaseUrl, parseApiError } from '../services/api';

export const LoginPage: React.FC = () => {
  const {
    authBackendOnline,
    authError,
    sessionExpiredNotice,
    clearSessionExpiredNotice,
    pendingGuestScan,
    login,
    refreshAuthStatus,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const registeredSuccess = searchParams.get('registered') === '1';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const signedIn = await login(email.trim().toLowerCase(), password, rememberMe);
      const from = (location.state as { from?: string } | null)?.from;
      if (signedIn.role === 'Administrator') {
        navigate(from && from.startsWith('/admin') ? from : '/admin/dashboard', { replace: true });
      } else {
        navigate(from && from.startsWith('/user') ? from : '/user/dashboard', { replace: true });
      }
    } catch (err) {
      setFormError(parseApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md bg-[#0D1422] border border-[#1E2B45] rounded-lg p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-md bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center">
            <Activity className="w-5 h-5 text-cyan-400" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-100">Sign In to BattGuard Edge</h1>
            <p className="text-xs text-slate-400">Access your personal scans, reports, and battery health logs.</p>
          </div>
        </div>

        {registeredSuccess && (
          <div className="p-3 rounded-md bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-200 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>Account created successfully. Please sign in with your email and password.</span>
          </div>
        )}

        {pendingGuestScan && (
          <div className="p-3 rounded-md bg-cyan-500/10 border border-cyan-500/30 text-xs text-cyan-100">
            You have a temporary guest scan in this session. After signing in, you can choose whether to save it to your account.
          </div>
        )}

        {sessionExpiredNotice && (
          <div className="p-3 rounded-md bg-red-950/30 border border-red-500/40 text-xs text-red-200 flex items-start justify-between gap-2">
            <div>
              <div className="font-semibold text-red-300">Session Expired</div>
              <p className="text-red-100/80 mt-0.5">Your access token expired or was rejected. Please sign in again.</p>
            </div>
            <button
              type="button"
              onClick={clearSessionExpiredNotice}
              className="text-[11px] text-red-300 hover:text-white shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {!authBackendOnline && (
          <div className="p-3 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 space-y-1.5">
            <div className="flex items-center gap-2 font-semibold">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>BACKEND DISCONNECTED</span>
            </div>
            <p className="text-amber-100/80 leading-relaxed">
              {authError ?? `Could not reach ${getApiBaseUrl()}/auth/status.`} Start the FastAPI backend to sign in.
            </p>
            <button
              type="button"
              onClick={() => void refreshAuthStatus()}
              className="px-2.5 py-1 bg-amber-400 text-slate-950 font-medium rounded"
            >
              Retry
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          <div className="flex items-center gap-2 text-cyan-300 font-medium">
            <ShieldCheck className="w-4 h-4" />
            <span>Registered User Sign In</span>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Email Address</label>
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

          <div className="flex items-center justify-between pt-0.5">
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="rounded border-[#253554] bg-[#0A101D] text-cyan-400"
              />
              <span>Remember me</span>
            </label>
            <Link to="/forgot-password" className="text-cyan-400 hover:text-cyan-300">
              Forgot password?
            </Link>
          </div>

          {formError && <p className="text-red-400">{formError}</p>}

          <button
            type="submit"
            disabled={submitting || !authBackendOnline}
            className="w-full py-2.5 px-4 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md transition-colors"
          >
            {submitting ? 'Signing In...' : 'Sign In'}
          </button>
        </form>

        <div className="space-y-2 text-xs text-center border-t border-[#1E2B45] pt-4 text-slate-400">
          <div>
            New to BattGuard Edge?{' '}
            <Link to="/register" className="text-cyan-400 hover:text-cyan-300 font-medium">
              Create an account
            </Link>
          </div>
          <div>
            Administrator?{' '}
            <Link to="/admin/login" className="text-amber-400 hover:text-amber-300 font-medium">
              Go to Admin Login
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};
