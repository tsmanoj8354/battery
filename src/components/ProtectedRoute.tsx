import React from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { Loader2, ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export const RequireAuth: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#070B14] flex items-center justify-center text-xs text-slate-300 gap-2">
        <Loader2 className="w-4 h-4 text-cyan-400 animate-spin" />
        <span>Verifying session...</span>
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  return children;
};

export const RequireAdmin: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { user, isAdmin, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#070B14] flex items-center justify-center text-xs text-slate-300 gap-2">
        <Loader2 className="w-4 h-4 text-cyan-400 animate-spin" />
        <span>Verifying administrator privileges...</span>
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/admin/login" state={{ from: location.pathname }} replace />;
  }
  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-[#070B14] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-[#0D1422] border border-red-500/40 rounded-lg p-6 text-center space-y-3">
          <ShieldAlert className="w-8 h-8 text-red-400 mx-auto" />
          <h1 className="text-lg font-semibold text-slate-100">Access Denied</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            Your account ({user.role}) does not have Administrator privileges. All admin endpoints also enforce this restriction on the backend.
          </p>
          <Link
            to="/user/dashboard"
            className="inline-block px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md"
          >
            Return to User Dashboard
          </Link>
        </div>
      </div>
    );
  }
  return children;
};
