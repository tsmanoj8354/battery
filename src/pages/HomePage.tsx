import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Camera,
  FileCheck2,
  Lock,
  ScanLine,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import { StatusLabel } from '../components/ServiceState';

const ACCESS_MODES = [
  {
    title: 'Public Guest Scan',
    subtitle: 'No account required',
    description:
      'Run real battery assembly inspections via live webcam or image upload. Guest images stay in temporary retention storage only and are never linked to a permanent profile.',
    icon: ScanLine,
    cta: 'Start Guest Scan',
    to: '/public/scan',
    accent: 'text-cyan-400 border-cyan-500/30 bg-cyan-500/10',
  },
  {
    title: 'Registered User Portal',
    subtitle: 'Personal inspection history',
    description:
      'Save authorized battery scans, download real PDF inspection reports, manage private inspection photos, and record measured battery health readings under your account.',
    icon: UserCheck,
    cta: 'Sign In or Register',
    to: '/register',
    accent: 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10',
  },
  {
    title: 'Administrator Console',
    subtitle: 'Role-protected operations',
    description:
      'Manage accounts, anonymized guest retention activity, AI datasets, YOLO model training & ONNX exports, SOP definitions, alerts, and tamper-evident audit chains.',
    icon: ShieldCheck,
    cta: 'Administrator Login',
    to: '/admin/login',
    accent: 'text-amber-400 border-amber-500/30 bg-amber-500/10',
  },
];

const CAPABILITIES = [
  {
    icon: Camera,
    title: 'Live Camera & Upload Scanning',
    detail: 'Inspect aerospace battery packs using the same vision inference pipeline across guest and authenticated sessions.',
  },
  {
    icon: FileCheck2,
    title: 'Component, Orientation & Polarity Checks',
    detail: 'Displays real YOLO detections, bounding boxes, confidence scores, polarity status, and assembly pass/fail/hold verdicts.',
  },
  {
    icon: Lock,
    title: 'Strict Role & Data Isolation',
    detail: 'Guest uploads expire automatically. Registered users only access their own records, photos, and PDF inspection reports.',
  },
  {
    icon: Users,
    title: 'PostgreSQL-Backed Traceability',
    detail: 'Accounts, sessions, inspections, reports, and hash-chained audit logs are persisted via FastAPI and Neon PostgreSQL.',
  },
];

export const HomePage: React.FC = () => {
  const { user, isAdmin } = useAuth();
  const { backendOnline, readiness, systemStatus } = useStation();

  const dbConnected = systemStatus?.database_connected ?? readiness?.database === 'connected';
  const modelReady = systemStatus?.ai_model_ready ?? Boolean(readiness?.yolo_model_loaded);
  const modelStatus = systemStatus?.ai_model_status ?? readiness?.ai_model_status;
  const guestReady = systemStatus?.guest_storage_ready;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 lg:py-16 space-y-14">
      <section className="grid lg:grid-cols-12 gap-8 items-center">
        <div className="lg:col-span-7 space-y-6">
          <div className="inline-flex items-center gap-3 px-3 py-1.5 rounded-md bg-[#0D1422] border border-[#1E2B45] text-xs">
            <StatusLabel
              tone={backendOnline ? 'green' : 'amber'}
              label={backendOnline ? 'Inference API Connected' : 'BACKEND DISCONNECTED'}
            />
            {backendOnline && (
              <span className="text-slate-500 font-mono">
                Model:{' '}
                {modelReady
                  ? systemStatus?.active_model_version ?? readiness?.active_model_version ?? 'Loaded'
                  : modelStatus === 'error'
                    ? 'Error'
                    : 'Not Configured'}
              </span>
            )}
          </div>

          <div className="space-y-3">
            <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-slate-100 leading-[1.12]">
              Intelligent Verification.
              <span className="block text-cyan-400">Safer Battery Assembly.</span>
            </h1>
            <p className="text-sm sm:text-base text-slate-400 max-w-2xl leading-relaxed">
              BattGuard Edge is an offline-ready aerospace battery assembly and maintenance verification platform.
              Scan batteries immediately as a guest, or sign in to preserve authorized inspection records, private
              photos, and tamper-evident PDF reports.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              to={user ? '/user/scan' : '/public/scan'}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md transition-colors"
            >
              <ScanLine className="w-4 h-4" />
              {user ? 'Open My Scanner' : 'Start Guest Scan'}
              <ArrowRight className="w-4 h-4" />
            </Link>

            {user ? (
              <Link
                to={isAdmin ? '/admin/dashboard' : '/user/dashboard'}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-slate-100 bg-[#0D1422] hover:bg-[#131C2E] border border-[#253554] rounded-md transition-colors"
              >
                {isAdmin ? 'Open Admin Console' : 'Go to My Dashboard'}
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="px-5 py-2.5 text-sm font-medium text-slate-100 bg-[#0D1422] hover:bg-[#131C2E] border border-[#253554] rounded-md transition-colors"
                >
                  Sign In
                </Link>
                <Link
                  to="/register"
                  className="px-5 py-2.5 text-sm font-medium text-cyan-300 hover:text-cyan-200 bg-transparent border border-cyan-500/35 rounded-md transition-colors"
                >
                  Create Account
                </Link>
              </>
            )}
          </div>
        </div>

        <div className="lg:col-span-5">
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-[#1E2B45] pb-3">
              <span className="text-xs font-mono uppercase tracking-wider text-slate-400">Live Service Status</span>
              <span className="text-[11px] font-mono text-cyan-400">No simulated data</span>
            </div>
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between py-1.5 border-b border-[#162136]">
                <span className="text-slate-400">Backend API</span>
                <StatusLabel tone={backendOnline ? 'green' : 'red'} label={backendOnline ? 'Connected' : 'Disconnected'} />
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-[#162136]">
                <span className="text-slate-400">PostgreSQL Database</span>
                <StatusLabel
                  tone={backendOnline ? (dbConnected ? 'green' : 'red') : 'slate'}
                  label={backendOnline ? (dbConnected ? 'Connected' : 'Disconnected') : 'Unknown'}
                />
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-[#162136]">
                <span className="text-slate-400">Vision Inference Model</span>
                <StatusLabel
                  tone={modelReady ? 'green' : modelStatus === 'error' ? 'red' : 'amber'}
                  label={
                    modelReady
                      ? systemStatus?.active_model_version ?? readiness?.active_model_version ?? 'Loaded'
                      : backendOnline
                        ? modelStatus === 'error'
                          ? 'Model Error'
                          : 'Model Not Configured'
                        : 'Unavailable'
                  }
                />
              </div>
              <div className="flex items-center justify-between py-1.5">
                <span className="text-slate-400">Guest Storage Policy</span>
                {backendOnline && guestReady !== undefined ? (
                  <StatusLabel
                    tone={guestReady ? 'green' : 'red'}
                    label={
                      guestReady
                        ? `Ready (${systemStatus?.guest_temp_retention_minutes ?? 30}m Auto-Cleanup)`
                        : 'Storage Error'
                    }
                  />
                ) : (
                  <span className="font-mono text-slate-400">Unverified (API Offline)</span>
                )}
              </div>
            </div>
            {!backendOnline && (
              <p className="text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/30 rounded-md p-3 leading-relaxed">
                Configure <span className="font-mono">VITE_API_BASE_URL</span> on the Render Static Site and ensure the
                FastAPI Web Service and Neon PostgreSQL database are reachable to enable live verification.
              </p>
            )}
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">Three Access Experiences. One Shared Platform.</h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Every role operates through the same BattGuard Edge interface with backend-enforced permissions and storage rules.
          </p>
        </div>

        <div className="grid md:grid-cols-3 gap-5">
          {ACCESS_MODES.map((mode) => {
            const Icon = mode.icon;
            return (
              <div
                key={mode.title}
                className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 flex flex-col justify-between gap-5"
              >
                <div className="space-y-3">
                  <div className={`w-10 h-10 rounded-md border flex items-center justify-center ${mode.accent}`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-slate-100">{mode.title}</h3>
                    <p className="text-[11px] font-mono text-slate-400 mt-0.5">{mode.subtitle}</p>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{mode.description}</p>
                </div>
                <Link
                  to={mode.to}
                  className="inline-flex items-center justify-between px-3.5 py-2 text-xs font-medium text-slate-100 bg-[#121B2D] hover:bg-[#19253D] border border-[#253554] rounded-md transition-colors"
                >
                  <span>{mode.cta}</span>
                  <ArrowRight className="w-3.5 h-3.5 text-cyan-400" />
                </Link>
              </div>
            );
          })}
        </div>
      </section>

      <section className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {CAPABILITIES.map((cap) => {
          const Icon = cap.icon;
          return (
            <div key={cap.title} className="bg-[#0A101D] border border-[#1E2B45] rounded-lg p-4 space-y-2">
              <Icon className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-slate-100">{cap.title}</h3>
              <p className="text-xs text-slate-400 leading-relaxed">{cap.detail}</p>
            </div>
          );
        })}
      </section>
    </div>
  );
};
