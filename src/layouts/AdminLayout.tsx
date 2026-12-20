import React, { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Activity,
  Bell,
  BookOpen,
  Camera,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Database,
  FileCheck2,
  GitBranch,
  HeartPulse,
  KeyRound,
  Layers,
  LayoutDashboard,
  LineChart,
  LogOut,
  Menu,
  Radio,
  Settings,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import { useRealtimeEvents } from '../hooks/useRealtimeEvents';
import { StatusLabel } from '../components/ServiceState';

interface AdminNavItem {
  to: string;
  label: string;
  icon: React.FC<{ className?: string }>;
  group: 'control' | 'ai' | 'system';
}

const ADMIN_NAV: AdminNavItem[] = [
  { to: '/admin/dashboard', label: 'Overview', icon: LayoutDashboard, group: 'control' },
  { to: '/admin/users', label: 'User Management', icon: Users, group: 'control' },
  { to: '/admin/guests', label: 'Guest Activity', icon: UserCheck, group: 'control' },
  { to: '/admin/inspections', label: 'All Inspections', icon: FileCheck2, group: 'control' },
  { to: '/admin/live', label: 'Live Monitoring', icon: Camera, group: 'control' },
  { to: '/admin/datasets', label: 'Dataset Management', icon: Database, group: 'ai' },
  { to: '/admin/training', label: 'AI Model Training', icon: Cpu, group: 'ai' },
  { to: '/admin/evaluation', label: 'Model Evaluation', icon: LineChart, group: 'ai' },
  { to: '/admin/models', label: 'Model Management', icon: Layers, group: 'ai' },
  { to: '/admin/sop', label: 'SOP Management', icon: GitBranch, group: 'ai' },
  { to: '/admin/alerts', label: 'Alerts', icon: Bell, group: 'system' },
  { to: '/admin/audit', label: 'Audit Logs', icon: ShieldCheck, group: 'system' },
  { to: '/admin/stations', label: 'Stations', icon: Radio, group: 'system' },
  { to: '/admin/health', label: 'System Health', icon: HeartPulse, group: 'system' },
  { to: '/admin/roles', label: 'Roles & Permissions', icon: KeyRound, group: 'system' },
  { to: '/admin/api-docs', label: 'API Docs', icon: BookOpen, group: 'system' },
  { to: '/admin/settings', label: 'Settings', icon: Settings, group: 'system' },
];

const GROUP_LABEL: Record<AdminNavItem['group'], string> = {
  control: 'Administration',
  ai: 'Vision AI & SOP',
  system: 'Governance & Infra',
};

export const AdminLayout: React.FC = () => {
  const { user, logout } = useAuth();
  const { backendOnline, readiness } = useStation();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const { connected: wsConnected } = useRealtimeEvents(backendOnline && Boolean(user));

  const handleLogout = async () => {
    await logout();
    navigate('/admin/login');
  };

  const renderGroup = (group: AdminNavItem['group']) => (
    <div key={group} className="mb-4">
      {!collapsed && <div className="px-3 mb-1 text-[10px] font-medium text-slate-500 uppercase tracking-wider">{GROUP_LABEL[group]}</div>}
      <div className="space-y-0.5">
        {ADMIN_NAV.filter((n) => n.group === group).map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/admin/dashboard'}
              onClick={() => setMobileOpen(false)}
              title={collapsed ? item.label : undefined}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-3 py-1.5 text-[13px] rounded-md transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-cyan-500/12 text-cyan-300 border border-cyan-500/25 font-medium'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-[#131C2E] border border-transparent'
                } ${collapsed ? 'justify-center px-2' : ''}`
              }
            >
              <Icon className="w-4 h-4 shrink-0" />
              {!collapsed && <span className="truncate">{item.label}</span>}
            </NavLink>
          );
        })}
      </div>
    </div>
  );

  const sidebar = (
    <div className="flex flex-col h-full bg-[#0A101D] border-r border-[#1E2B45]">
      <div className="h-14 flex items-center justify-between px-4 border-b border-[#1E2B45] shrink-0">
        <Link to="/admin/dashboard" className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-md bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4 text-cyan-400" />
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-100 whitespace-nowrap">BattGuard Edge</div>
              <div className="text-[10px] text-amber-400 whitespace-nowrap">Administrator Portal</div>
            </div>
          )}
        </Link>
        <button type="button" onClick={() => setMobileOpen(false)} className="lg:hidden p-1 text-slate-400">
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2.5 py-3" aria-label="Admin navigation">
        {renderGroup('control')}
        {renderGroup('ai')}
        {renderGroup('system')}
      </nav>

      <div className="p-2.5 border-t border-[#1E2B45] space-y-2 shrink-0">
        <button
          type="button"
          onClick={() => void handleLogout()}
          className="w-full flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-md"
        >
          <LogOut className="w-3.5 h-3.5" />
          {!collapsed && <span>Logout</span>}
        </button>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="hidden lg:flex w-full items-center justify-center gap-1.5 px-3 py-1 text-[11px] text-slate-400 hover:text-slate-100 bg-[#0E1626] border border-[#1E2B45] rounded-md"
        >
          {collapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <><ChevronLeft className="w-3.5 h-3.5" /><span>Collapse</span></>}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#070B14] text-slate-100">
      <aside className={`hidden lg:block shrink-0 h-screen sticky top-0 transition-[width] ${collapsed ? 'w-[68px]' : 'w-[252px]'}`}>
        {sidebar}
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/65" onClick={() => setMobileOpen(false)} />
          <aside className="relative w-[264px] h-full z-10">{sidebar}</aside>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 shrink-0 bg-[#0A101D] border-b border-[#1E2B45] px-4 flex items-center justify-between gap-3 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setMobileOpen(true)} className="lg:hidden p-1.5 text-slate-300">
              <Menu className="w-5 h-5" />
            </button>
            <span className="text-sm font-semibold text-slate-100">Administration Control Plane</span>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <div className="hidden xl:flex items-center gap-3 pr-2 border-r border-[#1E2B45]">
              <StatusLabel tone={readiness?.database === 'connected' ? 'green' : 'red'} label={readiness?.database === 'connected' ? 'Neon DB: Connected' : 'DB: Offline'} />
              <StatusLabel tone={backendOnline ? 'green' : 'red'} label={backendOnline ? 'API: Live' : 'API: Offline'} />
              <StatusLabel tone={wsConnected ? 'cyan' : 'slate'} label={wsConnected ? 'WS: Live' : 'WS: Off'} />
            </div>
            {user && (
              <div className="text-right leading-tight hidden sm:block">
                <div className="text-xs font-medium text-slate-200">{user.full_name}</div>
                <div className="text-[10px] font-mono text-amber-400">{user.operator_code} · Administrator</div>
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1600px] w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
};
