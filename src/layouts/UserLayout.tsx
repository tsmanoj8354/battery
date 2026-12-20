import React, { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Activity,
  BatteryCharging,
  Camera,
  FileCheck2,
  FileText,
  Image as ImageIcon,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  UploadCloud,
  UserCircle2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import { StatusLabel } from '../components/ServiceState';

const USER_NAV = [
  { to: '/user/dashboard', label: 'Overview', icon: LayoutDashboard },
  { to: '/user/scan', label: 'Live Scan', icon: Camera },
  { to: '/user/scan?mode=upload', label: 'Upload & Scan', icon: UploadCloud },
  { to: '/user/inspections', label: 'My Inspections', icon: FileCheck2 },
  { to: '/user/photos', label: 'My Photos', icon: ImageIcon },
  { to: '/user/battery-health', label: 'Battery Health', icon: BatteryCharging },
  { to: '/user/reports', label: 'My Reports', icon: FileText },
  { to: '/user/profile', label: 'My Profile', icon: UserCircle2 },
  { to: '/user/settings', label: 'Account Settings', icon: Settings },
];

export const UserLayout: React.FC = () => {
  const { user, logout, pendingGuestScan } = useAuth();
  const { backendOnline } = useStation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const sidebar = (
    <div className="flex flex-col h-full bg-[#0A101D] border-r border-[#1E2B45]">
      <div className="h-14 flex items-center justify-between px-4 border-b border-[#1E2B45] shrink-0">
        <Link to="/user/dashboard" className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-md bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4 text-cyan-400" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-100 whitespace-nowrap">BattGuard Edge</div>
            <div className="text-[10px] text-cyan-400 whitespace-nowrap">User Portal</div>
          </div>
        </Link>
        <button type="button" onClick={() => setMobileOpen(false)} className="lg:hidden p-1 text-slate-400">
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2.5 py-4 space-y-0.5" aria-label="User navigation">
        {USER_NAV.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/user/dashboard'}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-3 py-2 text-sm rounded-md transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-cyan-500/12 text-cyan-300 border border-cyan-500/25 font-medium'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-[#131C2E] border border-transparent'
                }`
              }
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>

      <div className="p-3 border-t border-[#1E2B45] space-y-2 shrink-0">
        {user && (
          <div className="px-2 py-1 text-xs leading-tight">
            <div className="font-medium text-slate-200 truncate">{user.full_name}</div>
            <div className="text-[11px] font-mono text-slate-500 truncate">{user.email}</div>
          </div>
        )}
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-md"
        >
          <LogOut className="w-3.5 h-3.5" />
          Logout
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#070B14] text-slate-100">
      <aside className="hidden lg:block w-[248px] shrink-0 h-screen sticky top-0">{sidebar}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/65" onClick={() => setMobileOpen(false)} />
          <aside className="relative w-[260px] h-full z-10">{sidebar}</aside>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 shrink-0 bg-[#0A101D] border-b border-[#1E2B45] px-4 flex items-center justify-between gap-3 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
              className="lg:hidden p-1.5 text-slate-300 hover:text-white"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="text-sm font-medium text-slate-200">Personal Inspection Workspace</span>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <StatusLabel tone={backendOnline ? 'green' : 'red'} label={backendOnline ? 'API Connected' : 'API Offline'} />
            <Link to="/public/scan" className="text-cyan-400 hover:text-cyan-300 whitespace-nowrap">
              Open Common Scanner
            </Link>
          </div>
        </header>

        {pendingGuestScan && (
          <div className="bg-cyan-950/35 border-b border-cyan-500/35 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-cyan-100">
              You have a temporary guest scan from before signing in ({pendingGuestScan.overall_status}). It has NOT been saved automatically.
            </span>
            <Link
              to="/user/scan"
              className="px-3 py-1 font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded whitespace-nowrap"
            >
              Review & Save to My Account
            </Link>
          </div>
        )}

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
};
