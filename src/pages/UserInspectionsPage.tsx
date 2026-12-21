import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Download, Eye, Search, X } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';
import { InspectionPhotoThumbnail } from '../components/InspectionPhotoThumbnail';
import type { UserInspectionItem } from '../types/battguard';

function defectSummary(item: UserInspectionItem): string {
  if (item.overall_status === 'PASS') return 'No Defects';
  if (item.overall_status === 'FAIL') return 'Defect Detected';
  return 'Review Required';
}

export const UserInspectionsPage: React.FC = () => {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<UserInspectionItem | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['user', 'inspections', page, search, statusFilter],
    queryFn: () =>
      api.userInspections({
        search: search.trim() || undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        page,
        page_size: 20,
      }),
  });

  const openDetail = async (id: string) => {
    setSelectedId(id);
    setDetailError(null);
    setDetail(null);
    setShowTechDetails(false);
    try {
      const res = await api.userInspection(id);
      setDetail(res);
    } catch (err) {
      setDetailError(parseApiError(err).message);
    }
  };

  const downloadPdf = async (reportId: string, label: string) => {
    setDownloadingId(reportId);
    try {
      const blob = await api.downloadReportBlob(reportId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${label}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setDownloadingId(null);
    }
  };

  if (query.isLoading) return <LoadingStatePanel label="Loading inspections..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 20));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">My Inspections</h1>
          <p className="text-xs text-slate-400 mt-0.5">Your saved battery inspection results.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search serial..."
              className="pl-8 pr-3 py-1.5 text-xs font-mono bg-[#0D1422] border border-[#253554] rounded-md text-slate-100 w-48"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="px-2.5 py-1.5 text-xs font-mono bg-[#0D1422] border border-[#253554] rounded-md text-slate-100"
          >
            <option value="ALL">All Results</option>
            <option value="PASS">PASS</option>
            <option value="FAIL">FAIL</option>
            <option value="HOLD">HOLD</option>
          </select>
        </div>
      </div>

      {items.length === 0 ? (
        <EmptyDataPanel
          message={
            search.trim() || statusFilter !== 'ALL'
              ? 'No inspections match your search or filter.'
              : 'No inspections saved yet.'
          }
        />
      ) : (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] uppercase text-slate-400 font-mono">
                <tr>
                  <th className="px-4 py-3">Image</th>
                  <th className="px-4 py-3">Inspection ID</th>
                  <th className="px-4 py-3">Inspection Date</th>
                  <th className="px-4 py-3">Detection Results</th>
                  <th className="px-4 py-3">Defect Status</th>
                  <th className="px-4 py-3">Final Result</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#18233A]">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-[#111A2C]">
                    <td className="px-4 py-2.5">
                      <InspectionPhotoThumbnail photoId={item.photo_id} />
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-200">
                      {item.battery_serial || item.id.slice(0, 8)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-300">
                      {new Date(item.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-slate-300">
                      {item.detections_count ?? 0} detected
                    </td>
                    <td className="px-4 py-3 text-slate-300">{defectSummary(item)}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`font-mono font-semibold ${
                          item.overall_status === 'PASS'
                            ? 'text-emerald-400'
                            : item.overall_status === 'FAIL'
                              ? 'text-red-400'
                              : 'text-amber-400'
                        }`}
                      >
                        {item.overall_status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => void openDetail(item.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] text-cyan-300 bg-[#121B2D] border border-[#253554] rounded"
                      >
                        <Eye className="w-3 h-3" />
                        Details
                      </button>
                      {item.report_id && (
                        <button
                          type="button"
                          disabled={downloadingId === item.report_id}
                          onClick={() => void downloadPdf(item.report_id!, `inspection-${item.id.slice(0, 8)}`)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded"
                        >
                          <Download className="w-3 h-3" />
                          PDF
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-3 border-t border-[#1E2B45] flex items-center justify-between text-xs text-slate-400">
            <span>
              Page {page} of {totalPages} ({total} records)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-3 py-1 bg-[#121B2D] border border-[#253554] rounded disabled:opacity-40"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1 bg-[#121B2D] border border-[#253554] rounded disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedId && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-[#0D1422] border border-[#253554] rounded-lg p-5 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#1E2B45] pb-3">
              <h2 className="text-sm font-semibold text-slate-100">Inspection Details</h2>
              <button type="button" onClick={() => setSelectedId(null)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            {detailError && <p className="text-xs text-red-400">{detailError}</p>}
            {!detail && !detailError && <LoadingStatePanel label="Loading inspection details..." />}
            {detail && (
              <div className="space-y-4 text-xs">
                <InspectionPhotoThumbnail photoId={detail.photo_id} size="lg" />

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                    <div className="text-[11px] text-slate-500">Inspection ID</div>
                    <div className="font-mono text-slate-200 mt-0.5 truncate">{detail.battery_serial || detail.id.slice(0, 8)}</div>
                  </div>
                  <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                    <div className="text-[11px] text-slate-500">Inspection Date</div>
                    <div className="text-slate-200 mt-0.5">{new Date(detail.created_at).toLocaleDateString()}</div>
                  </div>
                  <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                    <div className="text-[11px] text-slate-500">Defect Status</div>
                    <div className="text-slate-200 mt-0.5">{defectSummary(detail)}</div>
                  </div>
                  <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                    <div className="text-[11px] text-slate-500">Final Result</div>
                    <div className="font-mono font-semibold text-slate-100 mt-0.5">{detail.overall_status}</div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-300">
                    Detection Results ({detail.detections?.length ?? 0})
                  </div>
                  {!detail.detections || detail.detections.length === 0 ? (
                    <p className="text-slate-500">No detections recorded for this inspection.</p>
                  ) : (
                    <div className="divide-y divide-[#18233A] border border-[#1E2B45] rounded overflow-hidden">
                      {detail.detections.map((d, i) => (
                        <div key={i} className="p-2.5 bg-[#0A101D] flex items-center justify-between">
                          <div>
                            <div className="text-slate-200 font-medium">{d.class_name}</div>
                            <div className="text-[11px] text-slate-500">{d.verification_status}</div>
                          </div>
                          <span className="font-mono text-cyan-300">{(d.confidence * 100).toFixed(1)}%</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-[#1E2B45]">
                  <button
                    type="button"
                    onClick={() => setShowTechDetails((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"
                  >
                    {showTechDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    {showTechDetails ? 'Hide Technical Details' : 'Technical Details'}
                  </button>
                  {showTechDetails && (
                    <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px]">
                      <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                        <div className="text-slate-500">Polarity</div>
                        <div className="font-mono text-slate-200 mt-0.5">{detail.polarity_status ?? '—'}</div>
                      </div>
                      <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                        <div className="text-slate-500">Orientation</div>
                        <div className="font-mono text-slate-200 mt-0.5">{detail.orientation_summary ?? '—'}</div>
                      </div>
                      <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                        <div className="text-slate-500">Model</div>
                        <div className="font-mono text-slate-200 mt-0.5">{detail.model_version ?? '—'}</div>
                      </div>
                      <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                        <div className="text-slate-500">Processing Time</div>
                        <div className="font-mono text-slate-200 mt-0.5">{detail.inference_ms.toFixed(1)} ms</div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
