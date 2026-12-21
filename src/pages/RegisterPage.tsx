import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, AlertCircle, Eye, EyeOff, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { parseApiError } from '../services/api';

function evaluatePasswordStrength(pw: string): { score: number; label: string; color: string } {
  let score = 0;
  if (pw.length >= 10) score += 1;
  if (/[A-Z]/.test(pw)) score += 1;
  if (/[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;

  if (score <= 2) return { score, label: 'Weak', color: 'bg-red-500' };
  if (score <= 3) return { score, label: 'Moderate', color: 'bg-amber-400' };
  if (score === 4) return { score, label: 'Strong', color: 'bg-cyan-400' };
  return { score, label: 'Very Strong', color: 'bg-emerald-400' };
}

export const RegisterPage: React.FC = () => {
  const { register, isLoading, authStatusKind, authError, authDiagnostic, refreshAuthStatus } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [organization, setOrganization] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const strength = useMemo(() => evaluatePasswordStrength(password), [password]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    if (strength.score < 4) {
      setError('Password must be at least 10 characters with uppercase, lowercase, number, and symbol.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Password confirmation does not match.');
      return;
    }
    if (!acceptTerms) {
      setError('Please accept the Terms and Conditions to continue.');
      return;
    }

    setSubmitting(true);
    try {
      await register({
        full_name: fullName.trim(),
        email: email.trim().toLowerCase(),
        password,
        confirm_password: confirmPassword,
        organization: organization.trim() || undefined,
        employee_id: employeeId.trim() || undefined,
        accept_terms: acceptTerms,
      });
      navigate('/login?registered=1', { replace: true });
    } catch (err) {
      setError(parseApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-lg bg-[#0D1422] border border-[#1E2B45] rounded-lg p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-md bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center">
            <Activity className="w-5 h-5 text-cyan-400" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-100">Create Account</h1>
            <p className="text-xs text-slate-400">Save your personal inspections, photos, and reports.</p>
          </div>
        </div>

        {!isLoading && authStatusKind !== 'online' && (
          <div className="p-3 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold text-amber-300">
                  {authStatusKind === 'database_unavailable' ? 'Database Unavailable' : 'Backend Unavailable'}
                </div>
                <p>{authError || 'Unable to verify authentication service status.'}</p>
                {authDiagnostic && (
                  <p className="font-mono text-[10px] text-amber-200/80 break-all">{authDiagnostic}</p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void refreshAuthStatus()}
              className="px-2.5 py-1 bg-amber-400 text-slate-950 font-medium rounded shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          <div className="grid sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <label className="block text-slate-400 mb-1">Full Name *</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-slate-400 mb-1">Email Address *</label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Organization (optional)</label>
              <input
                type="text"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Employee ID (optional)</label>
              <input
                type="text"
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-slate-400 mb-1">Password *</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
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
              {password && (
                <div className="mt-1.5 space-y-1">
                  <div className="flex gap-1">
                    {[1, 2, 3, 4, 5].map((idx) => (
                      <div
                        key={idx}
                        className={`h-1 flex-1 rounded-full ${idx <= strength.score ? strength.color : 'bg-[#1E2B45]'}`}
                      />
                    ))}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Strength: <span className="text-slate-200">{strength.label}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="sm:col-span-2">
              <label className="block text-slate-400 mb-1">Confirm Password *</label>
              <input
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={acceptTerms}
              onChange={(e) => setAcceptTerms(e.target.checked)}
              className="mt-0.5 rounded border-[#253554] bg-[#0A101D] text-cyan-400"
            />
            <span className="text-[11px] leading-relaxed">
              I accept the Terms and Conditions for storing my inspection records and images under my account.
            </span>
          </label>

          {error && <p className="text-red-400">{error}</p>}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md transition-colors"
          >
            <UserPlus className="w-4 h-4" />
            {submitting ? 'Creating Account...' : 'Create Account'}
          </button>
        </form>

        <div className="text-xs text-slate-400 text-center border-t border-[#1E2B45] pt-4">
          Already have an account?{' '}
          <Link to="/login" className="text-cyan-400 hover:text-cyan-300 font-medium">
            Sign in
          </Link>
        </div>
      </div>
    </div>
  );
};
