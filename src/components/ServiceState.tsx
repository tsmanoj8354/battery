import React from 'react';
import { AlertCircle, Loader2, RefreshCw, WifiOff } from 'lucide-react';

interface ServiceStateNoticeProps {
  title?: string;
  description?: string;
  missingRequirement?: string;
  onRetry?: () => void;
}

export const ServiceStateNotice: React.FC<ServiceStateNoticeProps> = ({
  title = 'Service Unavailable',
  description = 'Unable to reach the service. Verify backend availability and click Retry.',
  missingRequirement,
  onRetry,
}) => {
  return (
    <div className="bg-[#0D1422] border border-red-500/35 rounded-lg p-5 space-y-3">
      <div className="flex items-start gap-3">
        <WifiOff className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <h3 className="text-sm font-semibold text-red-300">{title}</h3>
          <p className="text-xs text-slate-300 leading-relaxed">{description}</p>
          {missingRequirement && <p className="text-xs text-slate-400 leading-relaxed">{missingRequirement}</p>}
          {onRetry && (
            <div className="pt-1">
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const LoadingStatePanel: React.FC<{ label?: string }> = ({ label = 'Loading...' }) => (
  <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-8 flex items-center justify-center gap-2.5 text-xs text-slate-300">
    <Loader2 className="w-4 h-4 text-cyan-400 animate-spin" />
    <span>{label}</span>
  </div>
);

export const ErrorStatePanel: React.FC<{ message: string; onRetry?: () => void }> = ({ message, onRetry }) => (
  <div className="bg-red-950/20 border border-red-500/40 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
    <div className="flex items-start gap-2.5 text-xs text-red-200">
      <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
      <p className="leading-relaxed">{message}</p>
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
  title = 'No Records Found',
  message,
  action,
}) => (
  <div className="bg-[#0D1422] border border-dashed border-[#24324E] rounded-lg p-8 text-center space-y-2">
    <h3 className="text-xs font-semibold text-slate-200">{title}</h3>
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
