import React from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Loader2, RefreshCw, ServerOff } from 'lucide-react';
import { getApiBaseUrl } from '../services/api';
import { useStation } from '../context/StationContext';

interface ServiceStateNoticeProps {
  title?: string;
  description?: string;
  missingRequirement?: string;
  onRetry?: () => void;
}

/**
 * Honest connection status panel using required BACKEND DISCONNECTED phrasing.
 */
export const ServiceStateNotice: React.FC<ServiceStateNoticeProps> = ({
  title = 'BACKEND DISCONNECTED',
  description,
  missingRequirement,
  onRetry,
}) => {
  const { backendError, refetchHealth } = useStation();
  const baseUrl = getApiBaseUrl();

  return (
    <div className="bg-[#0D1422] border border-red-500/35 rounded-lg p-5 space-y-3">
      <div className="flex items-start gap-3">
        <ServerOff className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-mono font-semibold text-red-300">{title}</h3>
            <span className="font-mono text-[11px] text-slate-400">{baseUrl}</span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            {description ??
              backendError ??
              'Unable to reach the FastAPI backend. No simulated or hardcoded data is shown.'}
          </p>
          {missingRequirement && (
            <div className="flex items-start gap-2 pt-1 text-xs text-slate-400">
              <AlertCircle className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />
              <span>{missingRequirement}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => {
                refetchHealth();
                onRetry?.();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Connection
            </button>
            <Link
              to="/health"
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded-md transition-colors"
            >
              System Health
            </Link>
            <Link
              to="/settings"
              className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-[#0A101D] border border-[#1E2B45] rounded-md transition-colors"
            >
              API Settings
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};

export const LoadingStatePanel: React.FC<{ label?: string }> = ({ label = 'Loading from backend API...' }) => (
  <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-8 flex items-center justify-center gap-2.5 text-xs text-slate-300">
    <Loader2 className="w-4 h-4 text-cyan-400 animate-spin" />
    <span>{label}</span>
  </div>
);

export const ErrorStatePanel: React.FC<{ message: string; onRetry?: () => void }> = ({ message, onRetry }) => (
  <div className="bg-red-950/20 border border-red-500/40 rounded-lg p-5 flex flex-wrap items-start justify-between gap-3">
    <div className="flex items-start gap-2.5 text-xs text-red-200">
      <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
      <div>
        <div className="font-semibold text-red-300 mb-0.5">API Request Failed</div>
        <p className="leading-relaxed">{message}</p>
      </div>
    </div>
    {onRetry && (
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md shrink-0"
      >
        <RefreshCw className="w-3.5 h-3.5" />
        Retry
      </button>
    )}
  </div>
);

export const EmptyDataPanel: React.FC<{ title?: string; message: string; action?: React.ReactNode }> = ({
  title = 'NO RECORDS AVAILABLE',
  message,
  action,
}) => (
  <div className="bg-[#0D1422] border border-dashed border-[#24324E] rounded-lg p-8 text-center space-y-2">
    <h3 className="text-xs font-mono font-semibold text-slate-200 tracking-wide">{title}</h3>
    <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">{message}</p>
    {action && <div className="pt-2">{action}</div>}
  </div>
);

export const StatusLabel: React.FC<{
  tone: 'green' | 'red' | 'amber' | 'cyan' | 'slate';
  label: string;
}> = ({ tone, label }) => {
  const classes = {
    green: 'text-emerald-400',
    red: 'text-red-400',
    amber: 'text-amber-400',
    cyan: 'text-cyan-400',
    slate: 'text-slate-400',
  };
  const glyphs = {
    green: '●',
    red: '✕',
    amber: '▲',
    cyan: '◆',
    slate: '○',
  };
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${classes[tone]}`}>
      <span aria-hidden="true">{glyphs[tone]}</span>
      <span>{label}</span>
    </span>
  );
};
