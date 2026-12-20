import React from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { Activity, Camera, LogIn, ShieldCheck, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import { StatusLabel } from '../components/ServiceState';

export const PublicLayout: React.FC = () => {
  const { user, isAdmin } = useAuth();
  const { backendOnline } = useStation();

  return (
    <div className="min-h-screen flex flex-col bg-[#070B14] text-slate-100">
      <header className="sticky top-0 z-30 h-16 bg-[#0A101D]/95 backdrop-blur border-b border-[#1E2B45]">
        <div className="max-w-[1440px] mx-auto h-full px-4 lg:px-6 flex items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-2.5 shrink-0">
            <div className="w-8 h-8 rounded-md bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center">
              <Activity className="w-4 h-4 text-cyan-400" />
            </div>
            <div className="leading-tight">
              <div className="text-sm font-semibold text-slate-100 whitespace-nowrap">BattGuard Edge</div>
              <div className="text-[10px] text-slate-400 hidden sm:block">Aerospace Battery Verification</div>
            </div>
          </Link>

          <nav className="flex items-center gap-1 sm:gap-2 text-xs" aria-label="Public navigation">
            <NavLink
              to="/"
              end
              className={({ isActive }) =>
                `px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                  isActive ? 'text-cyan-300 bg-cyan-500/10' : 'text-slate-300 hover:text-white'
                }`
              }
            >
              Home
            </NavLink>
            <NavLink
              to="/public/scan"
              className={({ isActive }) =>
                `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'text-slate-950 bg-cyan-400'
                    : 'text-cyan-300 bg-cyan-500/10 border border-cyan-500/30 hover:bg-cyan-500/20'
                }`
              }
            >
              <Camera className="w-3.5 h-3.5" />
              Scan
            </NavLink>
            <NavLink
              to="/health"
              className={({ isActive }) =>
                `hidden md:inline-flex px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                  isActive ? 'text-cyan-300 bg-cyan-500/10' : 'text-slate-400 hover:text-white'
                }`
              }
            >
              System Health
            </NavLink>
          </nav>

          <div className="flex items-center gap-2 shrink-0 text-xs">
            <div className="hidden lg:block pr-2 border-r border-[#1E2B45]">
              <StatusLabel
                tone={backendOnline ? 'green' : 'red'}
                label={backendOnline ? 'API Live' : 'API Offline'}
              />
            </div>

            {user ? (
              <Link
                to={isAdmin ? '/admin/dashboard' : '/user/dashboard'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 whitespace-nowrap"
              >
                {isAdmin ? <ShieldCheck className="w-3.5 h-3.5" /> : null}
                {isAdmin ? 'Admin Console' : 'My Dashboard'}
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] whitespace-nowrap"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Sign In</span>
                </Link>
                <Link
                  to="/register"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 whitespace-nowrap"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Register</span>
                </Link>
                <Link
                  to="/admin/login"
                  className="hidden md:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-slate-400 hover:text-cyan-300 whitespace-nowrap"
                  title="Administrator Portal"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Admin
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 lg:px-6 py-6">
        <Outlet />
      </main>

      <footer className="border-t border-[#1E2B45] bg-[#0A101D] py-4 px-4 lg:px-6 text-[11px] text-slate-500">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
          <span>BattGuard Edge — Intelligent Verification. Safer Assembly. Complete Traceability.</span>
          <div className="flex items-center gap-4">
            <Link to="/public/scan" className="hover:text-cyan-300">
              Guest Scan
            </Link>
            <Link to="/register" className="hover:text-cyan-300">
              Create Account
            </Link>
            <Link to="/admin/login" className="hover:text-cyan-300">
              Admin Login
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
};
