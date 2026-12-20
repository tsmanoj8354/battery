import React, { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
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
  History,
  Layers,
  LayoutDashboard,
  LineChart,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  UserCircle2,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import { api } from '../services/api';
import { useRealtimeEvents } from '../hooks/useRealtimeEvents';
import { StatusLabel } from '../components/ServiceState';

interface NavEntry {
  to: string;
  label: string;
  icon: React.FC<{ className?: string }>;
  group: 'ops' | 'ai' | 'admin';
}

const NAV_ENTRIES: NavEntry[] = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, group: 'ops' },
  { to: '/inspection', label: 'Live Inspection', icon: Camera, group: 'ops' },
  { to: '/verification', label: 'Assembly Verification', icon: FileCheck2, group: 'ops' },
  { to: '/sop', label: 'SOP Workflow', icon: GitBranch, group: 'ops' },
  { to: '/training', label: 'AI Model Training', icon: Cpu, group: 'ai' },
  { to: '/datasets', label: 'Dataset Management', icon: Database, group: 'ai' },
  { to: '/evaluation', label: 'Model Evaluation', icon: LineChart, group: 'ai' },
  { to: '/models', label: 'Model Management', icon: Layers, group: 'ai' },
  { to: '/history', label: 'Verification History', icon: History, group: 'admin' },
  { to: '/audit', label: 'Audit & Traceability', icon: ShieldCheck, group: 'admin' },
  { to: '/users', label: 'User Management', icon: Users, group: 'admin' },
  { to: '/health', label: 'System Health', icon: HeartPulse, group: 'admin' },
  { to: '/api-docs', label: 'API Documentation', icon: BookOpen, group: 'admin' },
  { to: '/settings', label: 'System Settings', icon: Settings, group: 'admin' },
];

const GROUPS: Record<NavEntry['group'], string> = {
  ops: 'Operations',
  ai: 'Vision AI Pipeline',
  admin: 'Traceability & Admin',
};

export const DashboardLayout: React.FC = () => {
  const { user, logout } = useAuth();
  const { stationCode, setStationCode, batterySerial, setBatterySerial, cameraStatus, backendOnline, readiness } =
    useStation();
  const navigate = useNavigate();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const { connected: wsConnected } = useRealtimeEvents(backendOnline && Boolean(user));

  const alertsQuery = useQuery({
    queryKey: ['alerts'],
    queryFn: api.listAlerts,
    enabled: backendOnline && Boolean(user),
    refetchInterval: 20000,
    retry: false,
  });

  const unackCount = alertsQuery.data?.filter((a) => !a.acknowledged).length ?? 0;

  const renderNavGroup = (group: NavEntry['group']) => (
    <div key={group} className="mb-4">
      {!collapsed && (
        <div className="px-3 mb-1.5 text-[11px] font-medium text-slate-500 tracking-wide">{GROUPS[group]}</div>
      )}
      <div className="space-y-0.5">
        {NAV_ENTRIES.filter((n) => n.group === group).map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              onClick={() => setMobileOpen(false)}
              title={collapsed ? item.label : undefined}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-3 py-2 text-sm rounded-md transition-colors whitespace-nowrap ${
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

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#0A101D] border-r border-[#1E2B45]">
      <div className="h-14 flex items-center justify-between px-4 border-b border-[#1E2B45] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-md bg-cyan-500/15 border border-cyan-500/35 flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4 text-cyan-400" />
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-100 whitespace-nowrap">BattGuard Edge</div>
              <div className="text-[11px] text-slate-500 whitespace-nowrap truncate">Production Platform</div>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close sidebar"
          className="lg:hidden p-1.5 text-slate-400 hover:text-white"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2.5 py-4" aria-label="Main navigation">
        {renderNavGroup('ops')}
        {renderNavGroup('ai')}
        {renderNavGroup('admin')}
      </nav>

      <div className="p-3 border-t border-[#1E2B45] shrink-0">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="hidden lg:flex w-full items-center justify-center gap-1.5 px-3 py-1.5 text-xs text-slate-400 hover:text-slate-100 bg-[#0E1626] border border-[#1E2B45] rounded-md"
        >
          {collapsed ? (
            <ChevronRight className="w-3.5 h-3.5" />
          ) : (
            <>
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Collapse</span>
            </>
          )}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#070B14] text-slate-100">
      <aside
        className={`hidden lg:block shrink-0 h-screen sticky top-0 transition-[width] duration-200 ${
          collapsed ? 'w-[68px]' : 'w-[248px]'
        }`}
      >
        {sidebarContent}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/65" onClick={() => setMobileOpen(false)} aria-hidden="true" />
          <aside className="relative w-[264px] max-w-[85vw] h-full z-10">{sidebarContent}</aside>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top bar containing requested operational readouts */}
        <header className="min-h-14 shrink-0 bg-[#0A101D] border-b border-[#1E2B45] px-4 py-2 flex flex-wrap items-center justify-between gap-3 sticky top-0 z-30">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
              className="lg:hidden p-1.5 text-slate-300 hover:text-white rounded-md hover:bg-[#131C2E]"
            >
              <Menu className="w-5 h-5" />
            </button>

            <span className="text-sm font-semibold text-slate-100 whitespace-nowrap">BattGuard Edge</span>

            <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400">
              <label htmlFor="top-station" className="text-slate-500">
                Station
              </label>
              <input
                id="top-station"
                type="text"
                value={stationCode}
                onChange={(e) => setStationCode(e.target.value)}
                className="w-20 px-2 py-1 font-mono text-xs bg-[#121B2D] border border-[#233252] rounded text-slate-100"
              />
            </div>

            <div className="hidden md:flex items-center gap-2 text-xs text-slate-400">
              <label htmlFor="top-serial" className="text-slate-500">
                Serial
              </label>
              <input
                id="top-serial"
                type="text"
                value={batterySerial}
                onChange={(e) => setBatterySerial(e.target.value)}
                placeholder="BG-UNIT-ID"
                className="w-28 px-2 py-1 font-mono text-xs bg-[#121B2D] border border-[#233252] rounded text-cyan-300 placeholder:text-slate-600"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs shrink-0">
            <div className="hidden xl:flex items-center gap-3 pr-2 border-r border-[#1E2B45]">
              <StatusLabel
                tone={cameraStatus === 'connected' ? 'green' : cameraStatus === 'error' ? 'red' : 'slate'}
                label={`Cam: ${cameraStatus}`}
              />
              <StatusLabel
                tone={readiness?.yolo_model_loaded ? 'green' : 'amber'}
                label={readiness?.yolo_model_loaded ? `Model: ${readiness.active_model_version}` : 'Model: Unloaded'}
              />
              <StatusLabel
                tone={backendOnline ? 'green' : 'red'}
                label={backendOnline ? 'Backend: Healthy' : 'Backend: Offline'}
              />
              {user && (
                <StatusLabel
                  tone={wsConnected ? 'cyan' : 'slate'}
                  label={wsConnected ? 'WS: Live' : 'WS: Off'}
                />
              )}
            </div>

            <button
              type="button"
              onClick={() => setNotifOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#121B2D] hover:bg-[#18233A] border border-[#233252] text-slate-200 whitespace-nowrap"
            >
              <Bell className="w-3.5 h-3.5" />
              <span className="font-mono tabular-nums">{unackCount}</span>
            </button>

            {user ? (
              <div className="flex items-center gap-2 pl-1">
                <div className="hidden sm:flex flex-col text-right leading-tight">
                  <span className="text-xs font-medium text-slate-200 whitespace-nowrap">{user.full_name}</span>
                  <span className="text-[10px] font-mono text-cyan-400 whitespace-nowrap">
                    {user.operator_code} · {user.role}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void logout().then(() => navigate('/login'))}
                  title="Sign out"
                  aria-label="Sign out"
                  className="p-1.5 text-slate-400 hover:text-red-300 rounded-md hover:bg-[#131C2E]"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md whitespace-nowrap"
              >
                <UserCircle2 className="w-3.5 h-3.5" />
                Sign In
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1600px] w-full mx-auto">
          <Outlet />
        </main>
      </div>

      {/* Real backend notification drawer */}
      {notifOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="fixed inset-0 bg-black/60" onClick={() => setNotifOpen(false)} aria-hidden="true" />
          <section className="relative w-full max-w-md bg-[#0C1322] border-l border-[#1E2B45] h-full flex flex-col z-10">
            <div className="px-5 py-4 border-b border-[#1E2B45] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Notification Center</h2>
              <button
                type="button"
                onClick={() => setNotifOpen(false)}
                className="p-1.5 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {!backendOnline ? (
                <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded p-3">
                  Alert feed unavailable: backend API is disconnected.
                </div>
              ) : !user ? (
                <div className="text-xs text-slate-400 p-3">Sign in to view active station alerts.</div>
              ) : alertsQuery.data && alertsQuery.data.length > 0 ? (
                alertsQuery.data.map((alert) => (
                  <div key={alert.id} className="p-3 rounded-lg bg-[#0A101D] border border-[#1E2B45] space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span
                        className={`font-mono uppercase font-semibold ${
                          alert.severity === 'critical'
                            ? 'text-red-400'
                            : alert.severity === 'warning'
                              ? 'text-amber-400'
                              : 'text-cyan-400'
                        }`}
                      >
                        {alert.severity} · {alert.alert_type}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        {new Date(alert.created_at).toLocaleTimeString()}
                      </span>
                    </div>
                    <div className="font-medium text-slate-100">{alert.title}</div>
                    <div className="text-slate-400">{alert.message}</div>
                    <div className="text-slate-300 pt-1 border-t border-[#162035]">
                      Action: {alert.recommended_action}
                    </div>
                    {!alert.acknowledged && (
                      <button
                        type="button"
                        onClick={() => void api.acknowledgeAlert(alert.id).then(() => alertsQuery.refetch())}
                        className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2 pt-1"
                      >
                        Acknowledge
                      </button>
                    )}
                  </div>
                ))
              ) : (
                <div className="text-xs text-slate-500 text-center py-8">No active alerts recorded in database.</div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
