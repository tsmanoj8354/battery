import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Eye, FileText, Printer, X } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useToast } from '../context/ToastContext';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';
import { ImageInspectionViewer } from '../components/ImageInspectionViewer';
import {
  buildOverlayItemsFromDbDetections,
  dbVerificationToComponentStatus,
  statusBadgeMeta,
} from '../utils/detectionResults';
import type { ReportRecord, UserInspectionItem } from '../types/battguard';

export const UserReportsPage: React.FC = () => {
  const { pushToast } = useToast();
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [previewReport, setPreviewReport] = useState<ReportRecord | null>(null);
  const [previewInspection, setPreviewInspection] = useState<UserInspectionItem | null>(null);
  const [previewPhotoUrl, setPreviewPhotoUrl] = useState<string | null>(null);
  const [previewDims, setPreviewDims] = useState({ width: 0, height: 0 });
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [selectedBoxKey, setSelectedBoxKey] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['user', 'reports'],
    queryFn: api.userReports,
  });

  useEffect(() => {
    return () => {
      if (previewPhotoUrl && previewPhotoUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewPhotoUrl);
      }
    };
  }, [previewPhotoUrl]);

  const handleOpenPreview = async (report: ReportRecord) => {
    setPreviewReport(report);
    setPreviewInspection(null);
    setPreviewError(null);
    setSelectedBoxKey(null);
    if (previewPhotoUrl && previewPhotoUrl.startsWith('blob:')) {
      URL.revokeObjectURL(previewPhotoUrl);
    }
    setPreviewPhotoUrl(null);
    setPreviewDims({ width: 0, height: 0 });
    setPreviewLoading(true);

    try {
      const insp = await api.userInspection(report.inspection_id);
      setPreviewInspection(insp);
      if (insp.photo_id) {
        try {
          const blob = await api.userPhotoBlob(insp.photo_id);
          setPreviewPhotoUrl(URL.createObjectURL(blob));
        } catch {
          setPreviewPhotoUrl(null);
        }
      }
    } catch (err) {
      setPreviewError(parseApiError(err).message);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDownload = async (reportId: string, reportNumber: string) => {
    setDownloadError(null);
    setDownloadingId(reportId);
    try {
      const blob = await api.downloadReportBlob(reportId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${reportNumber}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      pushToast({ tone: 'success', title: `Downloaded ${reportNumber}.pdf` });
    } catch (err) {
      const msg = parseApiError(err).message;
      setDownloadError(msg);
      pushToast({ tone: 'error', title: 'PDF download failed', description: msg });
    } finally {
      setDownloadingId(null);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const overlayItems = useMemo(
    () => buildOverlayItemsFromDbDetections(previewInspection?.detections),
    [previewInspection?.detections]
  );

  if (query.isLoading) return <LoadingStatePanel label="Loading reports..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const reports = query.data ?? [];

  return (
    <div className="space-y-5">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Reports Center</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Preview interactive inspection reports with annotated images, print summaries, or download dual-image PDFs.
          </p>
        </div>
        <span className="text-xs font-mono text-slate-400 tabular-nums">
          {reports.length} report{reports.length === 1 ? '' : 's'}
        </span>
      </div>

      {downloadError && <ErrorStatePanel message={downloadError} />}

      {reports.length === 0 ? (
        <EmptyDataPanel message="No reports generated yet." />
      ) : (
        <div className="no-print bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] font-mono text-slate-400">
              <tr>
                <th className="px-4 py-3">Report Number</th>
                <th className="px-4 py-3">Battery ID</th>
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Overall Status</th>
                <th className="px-4 py-3">Size</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#18233A]">
              {reports.map((report) => (
                <tr key={report.id} className="hover:bg-[#111A2C] transition-colors">
                  <td className="px-4 py-3 font-mono text-cyan-300">{report.report_number}</td>
                  <td className="px-4 py-3 font-mono text-slate-200">{report.battery_serial || '—'}</td>
                  <td className="px-4 py-3 text-slate-200">{report.title}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`font-mono font-semibold ${
                        report.overall_status === 'PASS'
                          ? 'text-emerald-400'
                          : report.overall_status === 'FAIL'
                            ? 'text-red-400'
                            : 'text-amber-400'
                      }`}
                    >
                      {report.overall_status}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-400">
                    {(report.file_size_bytes / 1024).toFixed(1)} KB
                  </td>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                    {new Date(report.created_at).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => void handleOpenPreview(report)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-cyan-300 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      View Report
                    </button>
                    <button
                      type="button"
                      disabled={downloadingId === report.id}
                      onClick={() => void handleDownload(report.id, report.report_number)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {downloadingId === report.id ? 'Downloading...' : 'Download PDF'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Interactive ReportPreview Modal */}
      {previewReport && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-5xl bg-[#0D1422] border border-[#253554] rounded-lg overflow-hidden flex flex-col max-h-[92vh]">
            <div className="no-print px-5 py-3.5 border-b border-[#1E2B45] bg-[#0A101D] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileText className="w-4 h-4 text-cyan-400 shrink-0" />
                <span className="text-sm font-semibold text-slate-100 truncate">
                  {previewReport.report_number}
                </span>
                <span className="text-xs font-mono text-slate-400 truncate">
                  {previewReport.battery_serial || ''}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrint}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Report
                </button>
                <button
                  type="button"
                  disabled={downloadingId === previewReport.id}
                  onClick={() => void handleDownload(previewReport.id, previewReport.report_number)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 rounded"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download PDF
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewReport(null)}
                  aria-label="Close report preview"
                  className="p-1 text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              {previewLoading && <LoadingStatePanel label="Loading report details..." />}
              {previewError && <ErrorStatePanel message={previewError} />}

              {!previewLoading && !previewError && (
                <>
                  {/* Report Metadata Summary */}
                  <div className="grid sm:grid-cols-4 gap-3">
                    <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded">
                      <div className="text-[11px] text-slate-500">Battery ID</div>
                      <div className="font-mono text-cyan-300 mt-0.5">
                        {previewInspection?.battery_serial || previewReport.battery_serial || '—'}
                      </div>
                    </div>
                    <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded">
                      <div className="text-[11px] text-slate-500">Overall Condition</div>
                      <div
                        className={`font-mono font-semibold mt-0.5 ${
                          previewReport.overall_status === 'PASS'
                            ? 'text-emerald-400'
                            : previewReport.overall_status === 'FAIL'
                              ? 'text-red-400'
                              : 'text-amber-400'
                        }`}
                      >
                        {previewReport.overall_status}
                      </div>
                    </div>
                    <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded">
                      <div className="text-[11px] text-slate-500">Inspection Date</div>
                      <div className="font-mono text-slate-200 mt-0.5 tabular-nums">
                        {new Date(previewReport.created_at).toLocaleString()}
                      </div>
                    </div>
                    <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded">
                      <div className="text-[11px] text-slate-500">AI Model</div>
                      <div className="font-mono text-slate-200 mt-0.5 truncate">
                        {previewInspection?.model_version || '—'}
                      </div>
                    </div>
                  </div>

                  {/* Dual Original & Annotated Image View */}
                  {previewPhotoUrl && (
                    <div className="grid lg:grid-cols-2 gap-4">
                      <div className="bg-[#0A101D] border border-[#1E2B45] rounded-lg overflow-hidden">
                        <div className="px-3 py-2 border-b border-[#1E2B45] font-medium text-slate-300">
                          Original Battery Photograph
                        </div>
                        <div className="aspect-video bg-[#060911] flex items-center justify-center">
                          <img
                            src={previewPhotoUrl}
                            alt="Original inspection capture"
                            className="w-full h-full object-contain"
                          />
                        </div>
                      </div>

                      <div className="bg-[#0A101D] border border-[#1E2B45] rounded-lg overflow-hidden">
                        <div className="px-3 py-2 border-b border-[#1E2B45] font-medium text-slate-300">
                          Annotated Visual Detection Overlay
                        </div>
                        <ImageInspectionViewer
                          imageUrl={previewPhotoUrl}
                          imageAlt="Annotated detection overlay"
                          mediaWidth={previewDims.width}
                          mediaHeight={previewDims.height}
                          overlayItems={overlayItems}
                          selectedKey={selectedBoxKey}
                          onSelectKey={setSelectedBoxKey}
                          downloadFilename={`${previewReport.report_number}-annotated`}
                          onImageLoadDims={setPreviewDims}
                        />
                      </div>
                    </div>
                  )}

                  {/* Component Detection Table */}
                  <div className="bg-[#0A101D] border border-[#1E2B45] rounded-lg overflow-hidden">
                    <div className="px-4 py-2.5 border-b border-[#1E2B45] font-semibold text-slate-200">
                      Component Detection Breakdown ({previewInspection?.detections?.length ?? 0})
                    </div>
                    {!previewInspection?.detections || previewInspection.detections.length === 0 ? (
                      <div className="p-4 text-slate-400">No component detection records stored for this report.</div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-[#070B14] border-b border-[#1E2B45] font-mono text-[11px] text-slate-400">
                            <tr>
                              <th className="px-4 py-2.5">Component</th>
                              <th className="px-4 py-2.5">Confidence</th>
                              <th className="px-4 py-2.5">Status</th>
                              <th className="px-4 py-2.5">Defect / Finding</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#18233A]">
                            {previewInspection.detections.map((d, i) => {
                              const status = dbVerificationToComponentStatus(d.verification_status);
                              const meta = statusBadgeMeta(status);
                              return (
                                <tr
                                  key={d.id || i}
                                  onClick={() => setSelectedBoxKey(`db-det-${d.id || i}`)}
                                  className="hover:bg-[#111A2C] cursor-pointer"
                                >
                                  <td className="px-4 py-2.5 font-medium text-slate-100">{d.class_name}</td>
                                  <td className="px-4 py-2.5 font-mono tabular-nums text-slate-300">
                                    {d.confidence > 0 ? `${(d.confidence * 100).toFixed(1)}%` : 'N/A'}
                                  </td>
                                  <td className={`px-4 py-2.5 font-mono font-semibold ${meta.text}`}>
                                    {status}
                                  </td>
                                  <td className="px-4 py-2.5 text-slate-300">
                                    {d.detected_position || d.verification_status}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="text-[11px] font-mono text-slate-500 break-all">
                    Report SHA-256: {previewReport.sha256}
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
