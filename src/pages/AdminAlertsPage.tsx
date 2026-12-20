import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCircle2 } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const AdminAlertsPage: React.FC = () => {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['admin', 'alerts'], queryFn: api.listAlerts });

  const ackMutation = useMutation({
    mutationFn: (id: string) => api.acknowledgeAlert(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin', 'alerts'] }),
  });

  if (query.isLoading) return <LoadingStatePanel label="Loading system alerts..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const alerts = query.data ?? [];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">System Alerts</h1>
          <p className="text-xs text-slate-400 mt-0.5">Review and acknowledge inspection failures and operational alerts.</p>
        </div>
        <Bell className="w-5 h-5 text-cyan-400" />
      </div>

      {alerts.length === 0 ? (
        <EmptyDataPanel message="No active or historical alerts are recorded." />
      ) : (
        <div className="space-y-3">
          {alerts.map((alert) => (
            <div
              key={alert.id}
              className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 flex flex-wrap items-start justify-between gap-4 text-xs"
            >
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <span
                    className={`font-mono text-[11px] font-semibold uppercase ${
                      alert.severity === 'critical'
                        ? 'text-red-400'
                        : alert.severity === 'warning'
                          ? 'text-amber-400'
                          : 'text-cyan-400'
                    }`}
                  >
                    {alert.severity}
                  </span>
                  <span className="font-semibold text-slate-100">{alert.title}</span>
                </div>
                <p className="text-slate-300 leading-relaxed">{alert.message}</p>
                <p className="text-[11px] text-slate-500">
                  Action: {alert.recommended_action} · {new Date(alert.created_at).toLocaleString()}
                </p>
              </div>
              {alert.acknowledged ? (
                <span className="inline-flex items-center gap-1 text-emerald-400 font-mono text-[11px]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Acknowledged
                </span>
              ) : (
                <button
                  type="button"
                  disabled={ackMutation.isPending}
                  onClick={() => ackMutation.mutate(alert.id)}
                  className="px-3 py-1.5 font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded"
                >
                  Acknowledge
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
