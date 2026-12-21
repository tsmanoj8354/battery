import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BatteryCharging,
  Bell,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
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
import { api } from '../services/api';

const USER_NAV = [
  { to: '/user/dashboard', label: 'Overview', icon: LayoutDashboard },
  { to: '/user/live-scan', label: 'Live Scan', icon: Camera },
  { to: '/user/upload-scan', label: 'Upload & Scan', icon: UploadCloud },
  { to: '/user/inspections', label: 'Inspections', icon: FileCheck2 },
  { to: '/user/photos', label: 'Photos', icon: ImageIcon },
  { to: '/user/battery-health', label: 'Battery Health', icon: BatteryCharging },
  { to: '/user/analytics', label: 'Analytics', icon: BarChart3 },
  { to: '/user/reports', label: 'Reports', icon: FileText },
  { to: '/user/profile', label: 'Profile', icon: UserCircle2 },
  { to: '/user/settings', label: 'Settings', icon: Settings },
] as const;

export const UserLayout: React.FC = () => {
  const { user, logout, pendingGuestScan } = useAuth();
  const { backendOnline, dbOnline, healthLoading } = useStation();
  const navigate = useNavigate();
  const location = useLocation();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  const notifRef = useRef<HTMLDivElement | null>(null);
  const profileRef = useRef<HTMLDivElement | null>(null);

  const aiStatusQuery = useQuery({
    queryKey: ['shell', 'groq-status'],
    queryFn: () => api.groqAiStatus(false),
    staleTime: 30000,
    retry: 1,
  });

  const dashboardQuery = useQuery({
    queryKey: ['user', 'dashboard'],
    queryFn: api.userDashboard,
    staleTime: 20000,
    retry: 1,
  });

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (notifRef.current && !notifRef.current.contains(target)) {
        setNotifOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const currentNav = useMemo(() => {
    return (
      USER_NAV.find((item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)) ??
      USER_NAV[0]
    );
  }, [location.pathname]);

  // Real notifications derived strictly from service health + recent FAIL/HOLD inspections
  const notifications = useMemo(() => {
    const items: Array<{
      id: string;
      title: string;
      detail: string;
      tone: 'error' | 'warning';
      to: string;
      time?: string;
    }> = [];

    if (!healthLoading && !backendOnline) {
      items.push({
        id: 'sys-backend',
        title: 'Backend API unreachable',
        detail: 'Verify Node.js server connectivity.',
        tone: 'error',
        to: '/user/live-scan',
      });
    }
    if (!healthLoading && backendOnline && !dbOnline) {
      items.push({
        id: 'sys-db',
        title: 'Neon PostgreSQL offline',
        detail: 'Database persistence is currently unavailable.',
        tone: 'error',
        to: '/user/dashboard',
      });
    }
    if (aiStatusQuery.data && !aiStatusQuery.data.accessible) {
      items.push({
        id: 'sys-ai',
        title: 'Groq Vision AI attention required',
        detail: aiStatusQuery.data.detail,
        tone: 'warning',
        to: '/user/upload-scan',
      });
    }

    const recentAlerts = (dashboardQuery.data?.recent_scans ?? []).filter(
      (s) => s.overall_status === 'FAIL' || s.overall_status === 'HOLD'
    );
    for (const scan of recentAlerts.slice(0, 5)) {
      items.push({
        id: `scan-${scan.id}`,
        title:
          scan.overall_status === 'FAIL'
            ? `Defect detected · ${scan.battery_serial || scan.id.slice(0, 8)}`
            : `Review required · ${scan.battery_serial || scan.id.slice(0, 8)}`,
        detail: `${scan.defect_count ?? 0} defect record(s) · ${scan.source_mode || 'Inspection'}`,
        tone: scan.overall_status === 'FAIL' ? 'error' : 'warning',
        to: '/user/inspections',
        time: new Date(scan.created_at).toLocaleString(),
      });
    }

    return items;
  }, [aiStatusQuery.data, backendOnline, dashboardQuery.data?.recent_scans, dbOnline, healthLoading]);

  const handleLogout = async () => {
    setProfileMenuOpen(false);
    await logout();
    navigate('/login');
  };

  const renderSidebar = (isMobile = false) => {
    const isCollapsed = !isMobile && collapsed;
    return (
      <div className="flex flex-col h-full bg-[#090E1A] border-r border-[#1E2B45]">
        {/* Brand Header */}
        <div className="h-14 flex items-center justify-between px-3.5 border-b border-[#1E2B45] shrink-0">
          <Link
            to="/user/dashboard"
            onClick={() => setMobileOpen(false)}
            className={`flex items-center gap-2.5 min-w-0 ${isCollapsed ? 'justify-center w-full' : ''}`}
            title="BattGuard Edge"
          >
            <div className="w-7 h-7 rounded-md bg-cyan-500/15 border border-cyan-500/40 flex items-center justify-center shrink-0">
              <Activity className="w-4 h-4 text-cyan-400" />
            </div>
            {!isCollapsed && (
              <span className="text-xs font-bold tracking-[0.08em] text-slate-100 whitespace-nowrap uppercase">
                BATTGUARD EDGE
              </span>
            )}
          </Link>

          {isMobile ? (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation"
              className="p-1 text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            !isCollapsed && (
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                className="p-1 text-slate-400 hover:text-cyan-300 rounded"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )
          )}
        </div>

        {isCollapsed && !isMobile && (
          <div className="px-2 pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="w-full py-1.5 flex items-center justify-center text-slate-400 hover:text-cyan-300 bg-[#0D1422] border border-[#1E2B45] rounded-md"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto px-2.5 py-3.5 space-y-1" aria-label="Primary navigation">
          {USER_NAV.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/user/dashboard'}
                title={isCollapsed ? item.label : undefined}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  `relative flex items-center ${
                    isCollapsed ? 'justify-center px-2' : 'gap-2.5 px-3'
                  } py-2 text-[13px] rounded-md transition-colors duration-150 whitespace-nowrap ${
                    isActive
                      ? 'bg-cyan-500/12 text-cyan-300 border border-cyan-500/30 font-medium'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-[#121B2D] border border-transparent'
                  }`
                }
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!isCollapsed && <span className="truncate">{item.label}</span>}
              </NavLink>
            );
          })}
        </nav>

        {/* User Footer */}
        <div className="p-2.5 border-t border-[#1E2B45] space-y-2 shrink-0">
          {user && !isCollapsed && (
            <div className="px-2.5 py-1.5 rounded-md bg-[#0D1422] border border-[#18233A] text-xs leading-tight">
              <div className="font-medium text-slate-200 truncate">{user.full_name}</div>
              <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">{user.email}</div>
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleLogout()}
            title="Sign Out"
            className={`w-full flex items-center justify-center ${
              isCollapsed ? 'px-2' : 'gap-2 px-3'
            } py-2 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-md whitespace-nowrap`}
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            {!isCollapsed && <span>Sign Out</span>}
          </button>
        </div>
      </div>
    );
  };

  const aiAccessible = Boolean(aiStatusQuery.data?.accessible);

  return (
    <div className="min-h-screen flex bg-[#060911] text-slate-100">
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={`no-print hidden lg:block shrink-0 h-screen sticky top-0 transition-[width] duration-150 ${
          collapsed ? 'w-[68px]' : 'w-[244px]'
        }`}
      >
        {renderSidebar(false)}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/70" onClick={() => setMobileOpen(false)} />
          <aside className="relative w-[256px] h-full z-10">{renderSidebar(true)}</aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Top Command Header */}
        <header className="no-print h-14 shrink-0 bg-[#090E1A]/95 backdrop-blur-md border-b border-[#1E2B45] px-4 lg:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-1.5 text-slate-300 hover:text-white rounded-md border border-[#1E2B45]"
            >
              <Menu className="w-4 h-4" />
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-500 whitespace-nowrap">
                <Link to="/user/dashboard" className="hover:text-cyan-300 transition-colors">
                  BattGuard Edge
                </Link>
                <span aria-hidden="true">/</span>
                <span className="text-cyan-300 truncate">{currentNav.label}</span>
              </div>
              <div className="text-sm font-semibold text-slate-100 truncate leading-tight">
                {currentNav.label}
              </div>
            </div>
          </div>

          {/* Real Telemetry + Interactive Notification Center + User Menu */}
          <div className="flex items-center gap-3 shrink-0">
            <div className="hidden md:flex items-center gap-3 text-[11px] font-mono tabular-nums text-slate-400">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    healthLoading
                      ? 'bg-amber-400'
                      : backendOnline && dbOnline
                        ? 'bg-emerald-400'
                        : 'bg-red-400'
                  }`}
                />
                Backend:{' '}
                <span className={backendOnline ? 'text-emerald-400' : 'text-red-400'}>
                  {healthLoading ? 'Checking' : backendOnline ? 'Online' : 'Offline'}
                </span>
              </span>
              <span aria-hidden="true" className="text-slate-700">
                |
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    aiStatusQuery.isLoading ? 'bg-amber-400' : aiAccessible ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
                AI:{' '}
                <span className={aiAccessible ? 'text-emerald-400' : 'text-amber-300'}>
                  {aiStatusQuery.isLoading ? 'Checking' : aiAccessible ? 'Ready' : 'Attention'}
                </span>
              </span>
            </div>

            {/* Notification Popover */}
            <div ref={notifRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((o) => !o);
                  setProfileMenuOpen(false);
                }}
                aria-label="Open notifications"
                className="relative p-2 rounded-md bg-[#0D1422] border border-[#1E2B45] hover:border-[#2E4268] text-slate-300 hover:text-cyan-300"
              >
                <Bell className="w-4 h-4" />
                {notifications.length > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-[10px] font-mono font-bold text-white flex items-center justify-center tabular-nums">
                    {notifications.length}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 bg-[#0D1422] border border-[#253554] rounded-lg shadow-2xl overflow-hidden z-50">
                  <div className="px-3.5 py-2.5 border-b border-[#1E2B45] flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-100">Alerts &amp; Inspection Events</span>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {notifications.length}
                    </span>
                  </div>
                  {notifications.length === 0 ? (
                    <div className="p-4 text-xs text-slate-400 text-center">
                      All services operational. No recent defect or review alerts.
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-[#18233A]">
                      {notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => {
                            setNotifOpen(false);
                            navigate(n.to);
                          }}
                          className="w-full text-left px-3.5 py-2.5 hover:bg-[#131D32] flex items-start gap-2.5 text-xs"
                        >
                          <AlertTriangle
                            className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                              n.tone === 'error' ? 'text-red-400' : 'text-amber-400'
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-slate-100 truncate">{n.title}</div>
                            <div className="text-[11px] text-slate-400 truncate mt-0.5">{n.detail}</div>
                            {n.time && (
                              <div className="text-[10px] font-mono text-slate-500 mt-0.5">{n.time}</div>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* User Profile Dropdown */}
            {user && (
              <div ref={profileRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen((o) => !o);
                    setNotifOpen(false);
                  }}
                  className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#0D1422] border border-[#1E2B45] hover:border-[#2E4268] text-xs"
                >
                  <span className="w-5 h-5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 font-mono font-bold text-[11px] flex items-center justify-center shrink-0">
                    {user.full_name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="hidden sm:inline font-medium text-slate-200 max-w-[140px] truncate">
                    {user.full_name}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </button>

                {profileMenuOpen && (
                  <div className="absolute right-0 mt-2 w-52 bg-[#0D1422] border border-[#253554] rounded-lg shadow-2xl py-1 text-xs z-50">
                    <div className="px-3 py-2 border-b border-[#1E2B45]">
                      <div className="font-medium text-slate-100 truncate">{user.full_name}</div>
                      <div className="text-[11px] font-mono text-slate-400 truncate">{user.role}</div>
                    </div>
                    <Link
                      to="/user/profile"
                      onClick={() => setProfileMenuOpen(false)}
                      className="flex items-center gap-2 px-3 py-2 text-slate-300 hover:bg-[#131D32] hover:text-white"
                    >
                      <UserCircle2 className="w-3.5 h-3.5" />
                      Profile
                    </Link>
                    <Link
                      to="/user/settings"
                      onClick={() => setProfileMenuOpen(false)}
                      className="flex items-center gap-2 px-3 py-2 text-slate-300 hover:bg-[#131D32] hover:text-white"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      Settings
                    </Link>
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="w-full flex items-center gap-2 px-3 py-2 text-red-300 hover:bg-red-500/10 border-t border-[#1E2B45]"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign Out
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </header>

        {pendingGuestScan && (
          <div className="no-print bg-cyan-950/35 border-b border-cyan-500/35 px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-cyan-100">
              Unsaved guest scan detected ({pendingGuestScan.overall_status}). Save or discard it before starting a new inspection.
            </span>
            <Link
              to="/user/upload-scan"
              className="px-3 py-1 font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded whitespace-nowrap"
            >
              Review &amp; Save
            </Link>
          </div>
        )}

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto page-enter">
          <Outlet />
        </main>
      </div>
    </div>
  );
};
