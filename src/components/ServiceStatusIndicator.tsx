import React from 'react';
import { RefreshCw } from 'lucide-react';

export type IndicatorState = 'online' | 'degraded' | 'offline' | 'checking' | 'active' | 'idle';

export interface ServiceStatusItem {
  key: string;
  label: string;
  value: string;
  state: IndicatorState;
  detail?: string | null;
}

interface ServiceStatusIndicatorProps {
  items: ServiceStatusItem[];
  onRefresh?: () => void;
  refreshing?: boolean;
  compact?: boolean;
}

function toneClass(state: IndicatorState): string {
  switch (state) {
    case 'online':
    case 'active':
      return 'text-emerald-400';
    case 'degraded':
    case 'checking':
      return 'text-amber-300';
    case 'offline':
      return 'text-red-400';
    default:
      return 'text-slate-300';
  }
}

function dotClass(state: IndicatorState): string {
  switch (state) {
    case 'online':
    case 'active':
      return 'bg-emerald-400';
    case 'degraded':
    case 'checking':
      return 'bg-amber-400';
    case 'offline':
      return 'bg-red-400';
    default:
      return 'bg-slate-500';
  }
}

export const ServiceStatusIndicator: React.FC<ServiceStatusIndicatorProps> = ({
  items,
  onRefresh,
  refreshing = false,
  compact = false,
}) => {
  return (
    <div
      className={`bg-[#0D1422] border border-[#1E2B45] rounded-lg ${
        compact ? 'px-3.5 py-2.5' : 'p-4'
      } flex flex-wrap items-center justify-between gap-3`}
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-mono tabular-nums">
        {items.map((item) => (
          <div key={item.key} className="flex items-center gap-2 min-w-0" title={item.detail ?? undefined}>
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass(item.state)}`} />
            <span className="text-slate-400 whitespace-nowrap">{item.label}:</span>
            <span className={`font-semibold whitespace-nowrap ${toneClass(item.state)}`}>
              {item.value}
            </span>
          </div>
        ))}
      </div>

      {onRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-cyan-300 bg-[#0A101D] border border-[#253554] rounded-md disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
          Verify Services
        </button>
      )}
    </div>
  );
};
