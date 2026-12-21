import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, Check, Copy, Eye, EyeOff, KeyRound, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { parseApiError } from '../services/api';
import type { ApiErrorCategory } from '../types/battguard';

export const AdminLoginPage: React.FC = () => {
  const {
    isLoading,
    authBackendOnline,
    authStatusKind,
    authError,
    authDiagnostic,
    adminConfigured,
    firstRunClaimAvailable,
    adminMfaRequired,
    adminLogin,
    bootstrapAdminSetupMfa,
    bootstrapAdmin,
    refreshAuthStatus,
  } = useAuth();
  const navigate = useNavigate();

  // Standard sign-in state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCategory, setErrorCategory] = useState<ApiErrorCategory | null>(null);
  const [errorDiagnostic, setErrorDiagnostic] = useState<string | null>(null);
  const [lastFailedAction, setLastFailedAction] = useState<'login' | 'setup_mfa' | 'bootstrap' | null>(null);

  // First-run Administrator setup state (strictly locked once an admin exists in Neon)
  const [setupFullName, setSetupFullName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirmPassword, setSetupConfirmPassword] = useState('');
  const [setupMfaData, setSetupMfaData] = useState<{
    secret: string;
    otpauth_uri: string;
    enrollment_token: string;
  } | null>(null);
  const [setupMfaCode, setSetupMfaCode] = useState('');
  const [generatingMfa, setGeneratingMfa] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const showFirstRunSetup = authStatusKind === 'online' && authBackendOnline && !adminConfigured && firstRunClaimAvailable;

  const clearError = () => {
    setError(null);
    setErrorCategory(null);
    setErrorDiagnostic(null);
    setLastFailedAction(null);
  };

  const applyFormError = (err: unknown, action: 'login' | 'setup_mfa' | 'bootstrap') => {
    const parsed = parseApiError(err);
    setError(parsed.message);
    setErrorCategory(parsed.category ?? null);
    setErrorDiagnostic(parsed.diagnostic ?? null);
    setLastFailedAction(action);
    if (parsed.status === 409 && (action === 'setup_mfa' || action === 'bootstrap')) {
      void refreshAuthStatus();
    }
  };

  const isRetryableError =
    lastFailedAction !== null &&
    (errorCategory === 'backend_unavailable' ||
      errorCategory === 'database_unavailable' ||
      errorCategory === 'server_error');

  const errorLabel =
    errorCategory === 'backend_unavailable'
      ? 'Backend Unavailable'
      : errorCategory === 'database_unavailable'
        ? 'Database Unavailable'
        : errorCategory === 'invalid_credentials'
          ? 'Invalid Credentials'
          : errorCategory === 'unauthorized_admin'
            ? 'Unauthorized Administrator'
            : errorCategory === 'mfa_error'
              ? 'MFA Verification Failed'
              : errorCategory === 'validation'
                ? 'Validation Error'
                : errorCategory === 'server_error'
                  ? 'Server Error'
                  : null;

  const executeAdminLogin = async () => {
    clearError();
    setSubmitting(true);
    try {
      await adminLogin(email.trim().toLowerCase(), password, mfaCode.trim() || undefined, rememberMe);
      navigate('/admin/dashboard', { replace: true });
    } catch (err) {
      applyFormError(err, 'login');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeAdminLogin();
  };

  const handleGenerateBootstrapMfa = async () => {
    clearError();
    const cleanEmail = setupEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Enter a valid administrator email before generating your MFA key.');
      setErrorCategory('validation');
      return;
    }
    setGeneratingMfa(true);
    try {
      const mfa = await bootstrapAdminSetupMfa(cleanEmail);
      setSetupMfaData(mfa);
      setSetupMfaCode('');
      setCopyError(null);
    } catch (err) {
      applyFormError(err, 'setup_mfa');
    } finally {
      setGeneratingMfa(false);
    }
  };

  const executeBootstrapSubmit = async () => {
    clearError();
    if (setupPassword !== setupConfirmPassword) {
      setError('Password confirmation does not match.');
      setErrorCategory('validation');
      return;
    }
    if (adminMfaRequired && (!setupMfaData?.enrollment_token || setupMfaCode.trim().length !== 6)) {
      setError('Generate your MFA authenticator key and enter the 6-digit verification code.');
      setErrorCategory('mfa_error');
      return;
    }
    setSubmitting(true);
    try {
      await bootstrapAdmin({
        email: setupEmail.trim().toLowerCase(),
        full_name: setupFullName.trim(),
        password: setupPassword,
        enrollment_token: setupMfaData?.enrollment_token,
        mfa_code: setupMfaCode.trim() || undefined,
      });
      navigate('/admin/dashboard', { replace: true });
    } catch (err) {
      applyFormError(err, 'bootstrap');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBootstrapSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeBootstrapSubmit();
  };

  const handleRetryLastAction = async () => {
    if (lastFailedAction === 'login') {
      await executeAdminLogin();
    } else if (lastFailedAction === 'setup_mfa') {
      await handleGenerateBootstrapMfa();
    } else if (lastFailedAction === 'bootstrap') {
      await executeBootstrapSubmit();
    } else {
      await refreshAuthStatus();
    }
  };

  const handleCopySecret = async () => {
    if (!setupMfaData?.secret) return;
    setCopyError(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(setupMfaData.secret);
        setCopiedSecret(true);
        setTimeout(() => setCopiedSecret(false), 1800);
        return;
      }
      throw new Error('Clipboard unavailable');
    } catch {
      setCopyError('Clipboard access is blocked here. Please select and copy the key manually.');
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
            <h1 className="text-lg font-semibold text-slate-100">
              {showFirstRunSetup ? 'First-Run Administrator Setup' : 'Administrator Sign In'}
            </h1>
            <p className="text-xs text-slate-400">
              {showFirstRunSetup
                ? 'One-time setup to claim initial administrator access.'
                : 'Restricted to authorized administrators.'}
            </p>
          </div>
        </div>

        {isLoading && (
          <div className="p-3 rounded-md bg-[#0A101D] border border-[#1E2B45] text-xs text-slate-300 flex items-center gap-2">
            <Loader2 className="w-4 h-4 text-amber-400 animate-spin shrink-0" />
            <span>Checking authentication service...</span>
          </div>
        )}

        {!isLoading && authStatusKind !== 'online' && (
          <div className="p-3 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex items-start justify-between gap-3">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold text-amber-300">
                  {authStatusKind === 'database_unavailable' ? 'Database Unavailable' : 'Backend Unavailable'}
                </div>
                <p className="leading-relaxed">
                  {authError || 'Unable to verify authentication service status. Please retry.'}
                </p>
                {authDiagnostic && (
                  <p className="font-mono text-[10px] text-amber-200/80 break-all">{authDiagnostic}</p>
                )}
              </div>
            </div>
            <button
              type="button"
              disabled={isLoading}
              onClick={() => void refreshAuthStatus()}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 font-medium rounded shrink-0"
            >
              <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
              Retry
            </button>
          </div>
        )}

        {showFirstRunSetup ? (
          <form onSubmit={handleBootstrapSubmit} className="space-y-3.5 text-xs">
            <div className="p-3 rounded-md bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-100">
              No administrator exists in the database yet. Create the first Administrator account below. This form
              permanently locks once an administrator is registered.
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Full Name *</label>
              <input
                type="text"
                required
                value={setupFullName}
                onChange={(e) => setSetupFullName(e.target.value)}
                className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Administrator Email *</label>
              <input
                type="email"
                required
                autoComplete="email"
                value={setupEmail}
                onChange={(e) => {
                  setSetupEmail(e.target.value);
                  if (setupMfaData) {
                    setSetupMfaData(null);
                    setSetupMfaCode('');
                  }
                }}
                className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1">
                Password * <span className="text-slate-500">(10+ chars, upper/lower/digit/symbol)</span>
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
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
              <label className="block text-slate-400 mb-1">Confirm Password *</label>
              <input
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={setupConfirmPassword}
                onChange={(e) => setSetupConfirmPassword(e.target.value)}
                className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>

            <div className="p-3 rounded-md bg-[#0A101D] border border-[#253554] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-200 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                  Two-Factor Authenticator {adminMfaRequired ? '(Required)' : '(Recommended)'}
                </span>
                <button
                  type="button"
                  disabled={generatingMfa || !setupEmail.trim()}
                  onClick={() => void handleGenerateBootstrapMfa()}
                  className="px-2.5 py-1 bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/40 text-amber-200 rounded font-medium disabled:opacity-40"
                >
                  {generatingMfa ? 'Generating...' : setupMfaData ? 'Regenerate Key' : 'Generate Key'}
                </button>
              </div>

              {setupMfaData && (
                <div className="space-y-2 pt-1">
                  <div className="text-[11px] text-slate-400">
                    Add this secret key in Google Authenticator, 1Password, or Authy, then enter the 6-digit code:
                  </div>
                  <div className="flex items-center gap-2 bg-[#070B14] border border-[#1E2B45] rounded px-2.5 py-1.5">
                    <code className="font-mono text-amber-300 text-[11px] break-all flex-1">{setupMfaData.secret}</code>
                    <button
                      type="button"
                      onClick={() => void handleCopySecret()}
                      className="text-slate-400 hover:text-slate-200 shrink-0"
                      aria-label="Copy MFA secret"
                    >
                      {copiedSecret ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  {copyError && <p className="text-[11px] text-amber-300">{copyError}</p>}
                  <div>
                    <label className="block text-slate-400 mb-1">6-Digit Authenticator Code *</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required={adminMfaRequired}
                      placeholder="000000"
                      value={setupMfaCode}
                      onChange={(e) => setSetupMfaCode(e.target.value.replace(/\D/g, ''))}
                      className="w-full px-3 py-2 font-mono tracking-widest bg-[#070B14] border border-[#253554] rounded-md text-slate-100"
                    />
                  </div>
                </div>
              )}
            </div>

            {error && (
              <div className="p-2.5 rounded-md bg-red-950/30 border border-red-500/40 text-red-200 flex items-start justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  {errorLabel && <div className="font-semibold text-red-300">{errorLabel}</div>}
                  <p className="leading-relaxed">{error}</p>
                  {errorDiagnostic && (
                    <p className="font-mono text-[10px] text-red-200/80 break-all">{errorDiagnostic}</p>
                  )}
                </div>
                {isRetryableError && (
                  <button
                    type="button"
                    disabled={submitting || generatingMfa}
                    onClick={() => void handleRetryLastAction()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 font-medium rounded shrink-0"
                  >
                    <RefreshCw className={`w-3 h-3 ${submitting || generatingMfa ? 'animate-spin' : ''}`} />
                    Retry
                  </button>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || generatingMfa}
              className="w-full py-2.5 px-4 font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 disabled:opacity-40 rounded-md transition-colors"
            >
              {submitting ? 'Creating Administrator...' : 'Create Administrator Account'}
            </button>
          </form>
        ) : (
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
                Verification Code {adminMfaRequired ? '*' : '(if enabled)'}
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
              <span>Keep me signed in on this device</span>
            </label>

            {error && (
              <div className="p-2.5 rounded-md bg-red-950/30 border border-red-500/40 text-red-200 flex items-start justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  {errorLabel && <div className="font-semibold text-red-300">{errorLabel}</div>}
                  <p className="leading-relaxed">{error}</p>
                  {errorDiagnostic && (
                    <p className="font-mono text-[10px] text-red-200/80 break-all">{errorDiagnostic}</p>
                  )}
                </div>
                {isRetryableError && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleRetryLastAction()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 font-medium rounded shrink-0"
                  >
                    <RefreshCw className={`w-3 h-3 ${submitting ? 'animate-spin' : ''}`} />
                    Retry
                  </button>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || authStatusKind === 'checking'}
              className="w-full py-2.5 px-4 font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 disabled:opacity-40 rounded-md transition-colors"
            >
              {submitting ? 'Signing In...' : authStatusKind === 'checking' ? 'Checking Service...' : 'Sign In'}
            </button>
          </form>
        )}

        <div className="text-xs text-slate-400 text-center border-t border-[#1E2B45] pt-4">
          Standard account?{' '}
          <Link to="/login" className="text-cyan-400 hover:text-cyan-300 font-medium">
            User Sign In
          </Link>
        </div>
      </div>
    </div>
  );
};
