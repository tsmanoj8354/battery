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
    title: 'Guest Scan',
    subtitle: 'No account required',
    description:
      'Inspect a battery pack using your camera or by uploading an image. Guest results are temporary and never saved to an account.',
    icon: ScanLine,
    cta: 'Start Scan',
    to: '/public/scan',
    accent: 'text-cyan-400 border-cyan-500/30 bg-cyan-500/10',
  },
  {
    title: 'User Workspace',
    subtitle: 'Personal inspection history',
    description:
      'Save inspection results, review battery images, track health measurements, and download PDF reports.',
    icon: UserCheck,
    cta: 'Sign In or Register',
    to: '/register',
    accent: 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10',
  },
  {
    title: 'Administrator Console',
    subtitle: 'Operations management',
    description:
      'Manage users, inspect activity across stations, review quality alerts, and monitor audit records.',
    icon: ShieldCheck,
    cta: 'Admin Sign In',
    to: '/admin/login',
    accent: 'text-amber-400 border-amber-500/30 bg-amber-500/10',
  },
];

const CAPABILITIES = [
  {
    icon: Camera,
    title: 'Camera & Upload Scanning',
    detail: 'Run battery inspections from a connected camera or uploaded image.',
  },
  {
    icon: FileCheck2,
    title: 'Defect & Result Verification',
    detail: 'View detected components, defect status, and final pass or fail outcomes.',
  },
  {
    icon: Lock,
    title: 'Private Account Records',
    detail: 'Registered users access only their own inspections, images, and PDF reports.',
  },
  {
    icon: Users,
    title: 'Audit Traceability',
    detail: 'Maintain reliable inspection logs and role-based oversight across teams.',
  },
];

export const HomePage: React.FC = () => {
  const { user, isAdmin } = useAuth();
  const { backendOnline, readiness, systemStatus } = useStation();

  const dbConnected = systemStatus?.database_connected ?? readiness?.database === 'connected';
  const modelReady = systemStatus?.ai_model_ready ?? Boolean(readiness?.yolo_model_loaded);
  const modelStatus = systemStatus?.ai_model_status ?? readiness?.ai_model_status;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 lg:py-16 space-y-14">
      <section className="grid lg:grid-cols-12 gap-8 items-center">
        <div className="lg:col-span-7 space-y-6">
          <div className="space-y-3">
            <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-slate-100 leading-[1.12]">
              Intelligent Verification.
              <span className="block text-cyan-400">Safer Battery Assembly.</span>
            </h1>
            <p className="text-sm sm:text-base text-slate-400 max-w-2xl leading-relaxed">
              Verify battery assemblies using live camera capture or image upload. Run quick guest scans or sign in to save
              your inspection history and PDF reports.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              to={user ? '/user/upload-scan' : '/public/scan'}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md transition-colors"
            >
              <ScanLine className="w-4 h-4" />
              {user ? 'Open Scanner' : 'Start Guest Scan'}
              <ArrowRight className="w-4 h-4" />
            </Link>

            {user ? (
              <Link
                to={isAdmin ? '/admin/dashboard' : '/user/dashboard'}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-slate-100 bg-[#0D1422] hover:bg-[#131C2E] border border-[#253554] rounded-md transition-colors"
              >
                {isAdmin ? 'Admin Console' : 'My Dashboard'}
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
            <div className="border-b border-[#1E2B45] pb-3">
              <span className="text-xs font-semibold text-slate-200">Service Overview</span>
            </div>
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between py-1.5 border-b border-[#162136]">
                <span className="text-slate-400">Application Service</span>
                <StatusLabel tone={backendOnline ? 'green' : 'red'} label={backendOnline ? 'Online' : 'Offline'} />
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-[#162136]">
                <span className="text-slate-400">Database</span>
                <StatusLabel
                  tone={backendOnline ? (dbConnected ? 'green' : 'red') : 'slate'}
                  label={backendOnline ? (dbConnected ? 'Connected' : 'Disconnected') : 'Unavailable'}
                />
              </div>
              <div className="flex items-center justify-between py-1.5">
                <span className="text-slate-400">Inspection Engine</span>
                <StatusLabel
                  tone={modelReady ? 'green' : modelStatus === 'error' ? 'red' : 'amber'}
                  label={
                    modelReady
                      ? 'Ready'
                      : backendOnline
                        ? 'Unavailable'
                        : 'Offline'
                  }
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-100">Access Options</h2>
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
                    <p className="text-[11px] text-slate-400 mt-0.5">{mode.subtitle}</p>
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
