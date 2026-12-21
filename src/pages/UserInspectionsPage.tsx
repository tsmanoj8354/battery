import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  Image as ImageIcon,
  Search,
  X,
} from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useToast } from '../context/ToastContext';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';
import { InspectionPhotoThumbnail } from '../components/InspectionPhotoThumbnail';
import { ImageInspectionViewer } from '../components/ImageInspectionViewer';
import {
  buildOverlayItemsFromDbDetections,
  dbVerificationToComponentStatus,
  statusBadgeMeta,
} from '../utils/detectionResults';
import type { UserInspectionItem } from '../types/battguard';

type DatePreset = 'ALL' | 'TODAY' | '7D' | '30D';
type SortField = 'date_desc' | 'date_asc' | 'defects_desc' | 'status';

function defectSummary(item: UserInspectionItem): string {
  if (item.overall_status === 'PASS') return 'No Defects';
  if (item.overall_status === 'FAIL') return `${item.defect_count ?? 1} Defect(s)`;
  return 'Review Required';
}

export const UserInspectionsPage: React.FC = () => {
  const { pushToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialStatus = (searchParams.get('status') || 'ALL').toUpperCase();
  const initialInspectionId = searchParams.get('inspection');

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(
    ['ALL', 'PASS', 'FAIL', 'HOLD'].includes(initialStatus) ? initialStatus : 'ALL'
  );
  const [datePreset, setDatePreset] = useState<DatePreset>('ALL');
  const [sortBy, setSortBy] = useState<SortField>('date_desc');

  const [selectedId, setSelectedId] = useState<string | null>(initialInspectionId);
  const [detail, setDetail] = useState<UserInspectionItem | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailPhotoUrl, setDetailPhotoUrl] = useState<string | null>(null);
  const [detailPhotoDims, setDetailPhotoDims] = useState({ width: 0, height: 0 });
  const [selectedBoxKey, setSelectedBoxKey] = useState<string | null>(null);
  const [showOverlayInModal, setShowOverlayInModal] = useState(true);
  const [showOriginalOnly, setShowOriginalOnly] = useState(false);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['user', 'inspections', page, search, statusFilter],
    queryFn: () =>
      api.userInspections({
        search: search.trim() || undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        page,
        page_size: 25,
      }),
  });

  const openDetail = async (id: string) => {
    setSelectedId(id);
    setDetailError(null);
    setDetail(null);
    setSelectedBoxKey(null);
    setShowOverlayInModal(true);
    setShowOriginalOnly(false);
    setShowTechDetails(false);
    if (detailPhotoUrl && detailPhotoUrl.startsWith('blob:')) {
      URL.revokeObjectURL(detailPhotoUrl);
    }
    setDetailPhotoUrl(null);
    setDetailPhotoDims({ width: 0, height: 0 });

    try {
      const res = await api.userInspection(id);
      setDetail(res);
      if (res.photo_id) {
        try {
          const blob = await api.userPhotoBlob(res.photo_id);
          setDetailPhotoUrl(URL.createObjectURL(blob));
        } catch {
          setDetailPhotoUrl(null);
        }
      }
    } catch (err) {
      setDetailError(parseApiError(err).message);
    }
  };

  useEffect(() => {
    if (initialInspectionId) {
      void openDetail(initialInspectionId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInspectionId]);

  useEffect(() => {
    return () => {
      if (detailPhotoUrl && detailPhotoUrl.startsWith('blob:')) {
        URL.revokeObjectURL(detailPhotoUrl);
      }
    };
  }, [detailPhotoUrl]);

  const closeModal = () => {
    setSelectedId(null);
    setDetail(null);
    if (searchParams.has('inspection')) {
      const next = new URLSearchParams(searchParams);
      next.delete('inspection');
      setSearchParams(next, { replace: true });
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
      pushToast({ tone: 'success', title: 'PDF report downloaded' });
    } catch (err) {
      pushToast({ tone: 'error', title: 'PDF download failed', description: parseApiError(err).message });
    } finally {
      setDownloadingId(null);
    }
  };

  const rawItems = query.data?.items ?? [];

  const filteredAndSorted = useMemo(() => {
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const filtered = rawItems.filter((item) => {
      if (datePreset === 'ALL') return true;
      const t = new Date(item.created_at).getTime();
      if (datePreset === 'TODAY') return t >= startOfToday.getTime();
      if (datePreset === '7D') return now - t <= 7 * 86400_000;
      if (datePreset === '30D') return now - t <= 30 * 86400_000;
      return true;
    });

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      if (sortBy === 'date_asc') {
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      }
      if (sortBy === 'defects_desc') {
        return (b.defect_count ?? 0) - (a.defect_count ?? 0);
      }
      if (sortBy === 'status') {
        return a.overall_status.localeCompare(b.overall_status);
      }
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
    return sorted;
  }, [datePreset, rawItems, sortBy]);

  const modalOverlayItems = useMemo(
    () => buildOverlayItemsFromDbDetections(detail?.detections),
    [detail?.detections]
  );

  if (query.isLoading) return <LoadingStatePanel label="Loading inspections..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 25));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Inspection History</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Search, filter, and inspect saved battery evaluations with original and localized overlay imagery.
          </p>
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
              placeholder="Search Battery ID..."
              className="pl-8 pr-3 py-1.5 text-xs font-mono bg-[#0D1422] border border-[#253554] rounded-md text-slate-100 w-44"
            />
          </div>

          <select
            value={datePreset}
            onChange={(e) => setDatePreset(e.target.value as DatePreset)}
            aria-label="Filter by date range"
            className="px-2.5 py-1.5 text-xs font-mono bg-[#0D1422] border border-[#253554] rounded-md text-slate-100"
          >
            <option value="ALL">All Dates</option>
            <option value="TODAY">Today</option>
            <option value="7D">Last 7 Days</option>
            <option value="30D">Last 30 Days</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by status"
            className="px-2.5 py-1.5 text-xs font-mono bg-[#0D1422] border border-[#253554] rounded-md text-slate-100"
          >
            <option value="ALL">All Statuses</option>
            <option value="PASS">PASS</option>
            <option value="FAIL">FAIL</option>
            <option value="HOLD">HOLD</option>
          </select>

          <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono bg-[#0D1422] border border-[#253554] rounded-md text-slate-200">
            <ArrowUpDown className="w-3.5 h-3.5 text-cyan-400" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortField)}
              aria-label="Sort records"
              className="bg-transparent focus:outline-none text-xs"
            >
              <option value="date_desc" className="bg-[#0D1422]">Newest First</option>
              <option value="date_asc" className="bg-[#0D1422]">Oldest First</option>
              <option value="defects_desc" className="bg-[#0D1422]">Most Defects</option>
              <option value="status" className="bg-[#0D1422]">Status</option>
            </select>
          </div>
        </div>
      </div>

      {filteredAndSorted.length === 0 ? (
        <EmptyDataPanel
          message={
            search.trim() || statusFilter !== 'ALL' || datePreset !== 'ALL'
              ? 'No inspections match your search or active filters.'
              : 'No inspections saved yet.'
          }
        />
      ) : (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] font-mono text-slate-400">
                <tr>
                  <th className="px-4 py-3">Preview</th>
                  <th className="px-4 py-3">Inspection ID</th>
                  <th className="px-4 py-3">Battery ID</th>
                  <th className="px-4 py-3">Inspection Date</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3 text-right">Defects</th>
                  <th className="px-4 py-3 text-right">Confidence</th>
                  <th className="px-4 py-3">Overall Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#18233A]">
                {filteredAndSorted.map((item) => (
                  <tr key={item.id} className="hover:bg-[#111A2C] transition-colors">
                    <td className="px-4 py-2.5">
                      <InspectionPhotoThumbnail photoId={item.photo_id} />
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-400">{item.id.slice(0, 8)}</td>
                    <td className="px-4 py-3 font-mono text-cyan-300">
                      {item.battery_serial || '—'}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap font-mono tabular-nums text-slate-300">
                      {new Date(item.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-slate-300 whitespace-nowrap">
                      {item.source_mode || 'Upload & Scan'}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-mono tabular-nums ${
                        (item.defect_count ?? 0) > 0 ? 'text-red-400 font-semibold' : 'text-slate-400'
                      }`}
                    >
                      {item.defect_count ?? 0}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-300">
                      {typeof item.avg_confidence === 'number'
                        ? `${(item.avg_confidence * 100).toFixed(1)}%`
                        : 'N/A'}
                    </td>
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
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] text-cyan-300 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded"
                      >
                        <Eye className="w-3 h-3" />
                        Details
                      </button>
                      {item.report_id && (
                        <button
                          type="button"
                          disabled={downloadingId === item.report_id}
                          onClick={() => void downloadPdf(item.report_id!, `inspection-${item.id.slice(0, 8)}`)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 rounded disabled:opacity-40"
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
            <span className="font-mono tabular-nums">
              Page {page} of {totalPages} ({total} total records)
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

      {/* Detailed Visual Inspection Modal */}
      {selectedId && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-5xl bg-[#0D1422] border border-[#253554] rounded-lg overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-5 py-3.5 border-b border-[#1E2B45] flex items-center justify-between gap-3 bg-[#0A101D]">
              <div className="flex items-center gap-3 min-w-0">
                <h2 className="text-sm font-semibold text-slate-100">Inspection Record</h2>
                {detail && (
                  <span className="font-mono text-xs text-cyan-300 truncate">
                    {detail.battery_serial || detail.id.slice(0, 8)}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {detail?.report_id && (
                  <button
                    type="button"
                    disabled={downloadingId === detail.report_id}
                    onClick={() => void downloadPdf(detail.report_id!, `inspection-${detail.id.slice(0, 8)}`)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-emerald-400 hover:bg-emerald-300 rounded disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download PDF
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeModal}
                  aria-label="Close inspection details"
                  className="p-1 text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              {detailError && <ErrorStatePanel message={detailError} />}
              {!detail && !detailError && <LoadingStatePanel label="Loading inspection details..." />}

              {detail && (
                <>
                  {/* Visual Viewport + Detection Breakdown */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                    <div className="lg:col-span-7 bg-[#0A101D] border border-[#1E2B45] rounded-lg overflow-hidden">
                      <div className="px-3.5 py-2 border-b border-[#1E2B45] flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-200 inline-flex items-center gap-1.5">
                          <ImageIcon className="w-3.5 h-3.5 text-cyan-400" />
                          {showOriginalOnly ? 'Original Photograph' : 'Annotated Detection Viewport'}
                        </span>
                        {detailPhotoUrl && (
                          <button
                            type="button"
                            onClick={() => setShowOriginalOnly((v) => !v)}
                            className="px-2 py-0.5 text-[11px] font-mono rounded border border-[#253554] bg-[#0D1422] text-cyan-300 hover:border-cyan-400"
                          >
                            {showOriginalOnly ? 'Show Annotated Overlay' : 'View Original Image'}
                          </button>
                        )}
                      </div>

                      {detailPhotoUrl ? (
                        <ImageInspectionViewer
                          imageUrl={detailPhotoUrl}
                          imageAlt={`Inspection ${detail.id}`}
                          mediaWidth={detailPhotoDims.width}
                          mediaHeight={detailPhotoDims.height}
                          overlayItems={showOriginalOnly ? [] : modalOverlayItems}
                          selectedKey={selectedBoxKey}
                          onSelectKey={setSelectedBoxKey}
                          showBoxes={!showOriginalOnly && showOverlayInModal}
                          onToggleBoxes={() => setShowOverlayInModal((v) => !v)}
                          downloadFilename={`battguard-inspection-${detail.battery_serial || detail.id.slice(0, 8)}`}
                          onImageLoadDims={setDetailPhotoDims}
                        />
                      ) : (
                        <div className="py-12 text-center text-slate-500">
                          Original image file is unavailable for this inspection record.
                        </div>
                      )}
                    </div>

                    <div className="lg:col-span-5 space-y-4">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                          <div className="text-[11px] text-slate-500">Battery ID</div>
                          <div className="font-mono text-slate-100 mt-0.5 truncate">
                            {detail.battery_serial || '—'}
                          </div>
                        </div>
                        <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                          <div className="text-[11px] text-slate-500">Overall Status</div>
                          <div
                            className={`font-mono font-semibold mt-0.5 ${
                              detail.overall_status === 'PASS'
                                ? 'text-emerald-400'
                                : detail.overall_status === 'FAIL'
                                  ? 'text-red-400'
                                  : 'text-amber-400'
                            }`}
                          >
                            {detail.overall_status}
                          </div>
                        </div>
                        <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                          <div className="text-[11px] text-slate-500">Defect Status</div>
                          <div className="text-slate-200 mt-0.5">{defectSummary(detail)}</div>
                        </div>
                        <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                          <div className="text-[11px] text-slate-500">Source &amp; Time</div>
                          <div className="text-slate-200 mt-0.5 truncate">
                            {detail.source_mode || 'Upload & Scan'}
                          </div>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="text-xs font-medium text-slate-300">
                          Detected Components ({detail.detections?.length ?? 0})
                        </div>
                        {!detail.detections || detail.detections.length === 0 ? (
                          <p className="text-slate-500 p-3 bg-[#0A101D] border border-[#1E2B45] rounded">
                            No detections recorded for this inspection.
                          </p>
                        ) : (
                          <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1">
                            {detail.detections.map((d, i) => {
                              const key = `db-det-${d.id || i}`;
                              const status = dbVerificationToComponentStatus(d.verification_status);
                              const meta = statusBadgeMeta(status);
                              const isSelected = selectedBoxKey === key;
                              return (
                                <button
                                  key={key}
                                  type="button"
                                  onClick={() => setSelectedBoxKey(isSelected ? null : key)}
                                  className={`w-full text-left p-2.5 rounded border transition-colors ${
                                    isSelected
                                      ? 'bg-[#131F36] border-cyan-400/70'
                                      : 'bg-[#0A101D] border-[#1E2B45] hover:border-[#2E4268]'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-slate-100 font-medium truncate">{d.class_name}</span>
                                    <span className={`font-mono text-[10px] font-semibold ${meta.text}`}>
                                      {status}
                                    </span>
                                  </div>
                                  <div className="mt-1 flex items-center justify-between text-[10px] font-mono text-slate-400 tabular-nums">
                                    <span>
                                      Confidence:{' '}
                                      {d.confidence > 0 ? `${(d.confidence * 100).toFixed(1)}%` : 'N/A'}
                                    </span>
                                    <span>{d.verification_status}</span>
                                  </div>
                                  {d.detected_position && (
                                    <p className="mt-1 text-[11px] text-slate-300 leading-snug">
                                      {d.detected_position}
                                    </p>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Technical Metadata Accordion */}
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
                          <div className="text-slate-500">Image Quality</div>
                          <div className="font-mono text-slate-200 mt-0.5">{detail.polarity_status ?? '—'}</div>
                        </div>
                        <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                          <div className="text-slate-500">Inspection Summary</div>
                          <div className="text-slate-200 mt-0.5 line-clamp-2">{detail.orientation_summary ?? '—'}</div>
                        </div>
                        <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                          <div className="text-slate-500">AI Model</div>
                          <div className="font-mono text-slate-200 mt-0.5 truncate">{detail.model_version ?? '—'}</div>
                        </div>
                        <div className="p-2.5 bg-[#0A101D] border border-[#1E2B45] rounded">
                          <div className="text-slate-500">Processing Time</div>
                          <div className="font-mono text-slate-200 mt-0.5 tabular-nums">
                            {detail.inference_ms.toFixed(0)} ms
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
