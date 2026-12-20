import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Mail } from 'lucide-react';
import { api, parseApiError } from '../services/api';

export const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ message: string; smtp_configured: boolean; email_dispatched: boolean } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.forgotPassword(email.trim().toLowerCase());
      setResult(res);
    } catch (err) {
      setError(parseApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md bg-[#0D1422] border border-[#1E2B45] rounded-lg p-6 space-y-5">
        <div className="space-y-1">
          <h1 className="text-lg font-semibold text-slate-100">Reset Your Password</h1>
          <p className="text-xs text-slate-400">
            Enter your account email. If SMTP delivery is configured on the backend, a reset link will be sent.
          </p>
        </div>

        {result ? (
          <div className="space-y-4">
            <div
              className={`p-3.5 rounded-md border text-xs flex items-start gap-2 ${
                result.smtp_configured && result.email_dispatched
                  ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                  : 'bg-amber-500/10 border-amber-500/35 text-amber-200'
              }`}
            >
              {result.smtp_configured && result.email_dispatched ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              )}
              <div className="space-y-1">
                <p>{result.message}</p>
                {!result.smtp_configured && (
                  <p className="text-[11px] opacity-85">
                    SMTP is not configured on the backend server. Configure SMTP_HOST, SMTP_USER, and SMTP_PASSWORD to
                    dispatch reset emails automatically.
                  </p>
                )}
              </div>
            </div>
            <Link
              to="/reset-password"
              className="block w-full text-center py-2 text-xs font-medium text-cyan-300 bg-[#121B2D] border border-[#253554] rounded-md"
            >
              Already have a reset token? Enter it here
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
            <div>
              <label className="block text-slate-400 mb-1">Email Address</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>

            {error && <p className="text-red-400">{error}</p>}

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
            >
              <Mail className="w-4 h-4" />
              {submitting ? 'Submitting...' : 'Request Reset Link'}
            </button>
          </form>
        )}

        <div className="text-xs text-slate-400 text-center border-t border-[#1E2B45] pt-4">
          Remembered your password?{' '}
          <Link to="/login" className="text-cyan-400 hover:text-cyan-300 font-medium">
            Back to Sign In
          </Link>
        </div>
      </div>
    </div>
  );
};
