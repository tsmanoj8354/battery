import React, { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, Download, Search, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useStation } from '../context/StationContext';
import { truncateHash } from '../utils/crypto';
import { downloadCsv, downloadJson } from '../utils/export';
import type { AuditVerificationReport } from '../types/battguard';
import {
  EmptyDataPanel,
  ErrorStatePanel,
  LoadingStatePanel,
  ServiceStateNotice,
} from '../components/ServiceState';

export const AuditTraceabilityPage: React.FC = () => {
  const { backendOnline } = useStation();
  const [serial, setSerial] = useState('');
  const [operator, setOperator] = useState('');
  const [report, setReport] = useState<AuditVerificationReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const auditQuery = useQuery({
    queryKey: ['audit-logs', serial, operator],
    queryFn: () =>
      api.listAuditLogs({
        serial: serial || undefined,
        operator: operator || undefined,
        page: 1,
        page_size: 50,
      }),
    enabled: backendOnline,
    retry: false,
  });

  const verifyMut = useMutation({
    mutationFn: api.verifyAuditChain,
    onSuccess: (res) => {
      setError(null);
      setReport(res);
    },
    onError: (err) => setError(parseApiError(err).message),
  });

  const items = auditQuery.data?.items ?? [];

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-semibold text-slate-100">Audit & Traceability</h2>
        <p className="text-xs text-slate-400 mt-1">
          Append-only server-side SHA-256 hash chain using canonical JSON serialization. For stronger tamper resistance in production, enable external hash anchoring or immutable WORM storage via <span className="font-mono">AUDIT_ANCHOR_WEBHOOK_URL</span>.
        </p>
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Connect the FastAPI + PostgreSQL backend to query append-only audit records and execute POST /api/audit/verify."
          onRetry={() => void auditQuery.refetch()}
        />
      )}

      {backendOnline && auditQuery.isLoading && <LoadingStatePanel label="Loading hash-chained audit ledger..." />}

      {backendOnline && auditQuery.isError && (
        <ErrorStatePanel message={parseApiError(auditQuery.error).message} onRetry={() => void auditQuery.refetch()} />
      )}

      {error && (
        <div className="px-4 py-2.5 rounded bg-red-500/10 border border-red-500/35 text-xs text-red-300">{error}</div>
      )}

      {report && (
        <div
          className={`p-4 rounded-lg border text-xs flex items-start gap-3 ${
            report.is_valid
              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
              : 'bg-red-500/10 border-red-500/40 text-red-200'
          }`}
        >
          {report.is_valid ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          ) : (
            <ShieldAlert className="w-5 h-5 text-red-400 shrink-0" />
          )}
          <div className="space-y-1">
            <div className="font-semibold text-sm">
              {report.is_valid ? 'Server Audit Chain Valid' : 'Server Audit Chain Integrity Failure'}
            </div>
            <p>{report.message}</p>
            <p className="text-[11px] opacity-80">{report.storage_note}</p>
          </div>
        </div>
      )}

      {backendOnline && !auditQuery.isLoading && !auditQuery.isError && (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1E2B45] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-52">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={serial}
                  onChange={(e) => setSerial(e.target.value)}
                  placeholder="Battery serial..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100"
                />
              </div>
              <input
                type="text"
                value={operator}
                onChange={(e) => setOperator(e.target.value)}
                placeholder="Operator ID..."
                className="w-36 px-2.5 py-1.5 text-xs font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => verifyMut.mutate()}
                disabled={verifyMut.isPending}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Verify Integrity
              </button>
              <button
                type="button"
                disabled={items.length === 0}
                onClick={() =>
                  downloadCsv(
                    'battguard_audit_logs.csv',
                    [
                      { key: 'sequence_number', label: 'Seq' },
                      { key: 'battery_serial', label: 'Serial' },
                      { key: 'operator_id', label: 'Operator' },
                      { key: 'station_id', label: 'Station' },
                      { key: 'assembly_step', label: 'Step' },
                      { key: 'detection_result', label: 'Result' },
                      { key: 'model_version', label: 'Model' },
                      { key: 'keyframe_hash', label: 'Keyframe Hash' },
                      { key: 'previous_hash', label: 'Previous Hash' },
                      { key: 'current_hash', label: 'Current Hash' },
                    ],
                    items as unknown as Record<string, unknown>[]
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs bg-[#121B2D] border border-[#253554] text-slate-200 rounded disabled:opacity-40"
              >
                <Download className="w-3 h-3" /> CSV
              </button>
              <button
                type="button"
                disabled={items.length === 0}
                onClick={() => downloadJson('battguard_audit_logs.json', items)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs bg-[#121B2D] border border-[#253554] text-slate-200 rounded disabled:opacity-40"
              >
                <Download className="w-3 h-3" /> JSON
              </button>
            </div>
          </div>

          {items.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0A101D] text-slate-400 border-b border-[#1E2B45]">
                  <tr>
                    <th className="py-2.5 px-3">Seq</th>
                    <th className="py-2.5 px-3">Serial</th>
                    <th className="py-2.5 px-3">Operator</th>
                    <th className="py-2.5 px-3">Step</th>
                    <th className="py-2.5 px-3">Result</th>
                    <th className="py-2.5 px-3">Model</th>
                    <th className="py-2.5 px-3">Prev Hash</th>
                    <th className="py-2.5 px-3">Current Hash</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#162035] font-mono">
                  {items.map((e) => (
                    <tr key={e.id} className="hover:bg-[#121B2D]">
                      <td className="py-2.5 px-3 text-slate-400">{e.sequence_number}</td>
                      <td className="py-2.5 px-3 text-cyan-300">{e.battery_serial}</td>
                      <td className="py-2.5 px-3 text-slate-300">{e.operator_id}</td>
                      <td className="py-2.5 px-3 font-sans text-slate-200">{e.assembly_step}</td>
                      <td className="py-2.5 px-3 font-sans text-slate-300">{e.detection_result}</td>
                      <td className="py-2.5 px-3 text-slate-400">{e.model_version}</td>
                      <td className="py-2.5 px-3 text-slate-500" title={e.previous_hash}>{truncateHash(e.previous_hash, 6)}</td>
                      <td className="py-2.5 px-3 text-emerald-400" title={e.current_hash}>{truncateHash(e.current_hash, 6)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyDataPanel message="Server-side SHA-256 audit entries will appear here once inspections or SOP overrides execute." />
          )}
        </div>
      )}
    </div>
  );
};
