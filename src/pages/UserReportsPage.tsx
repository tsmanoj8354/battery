import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileText } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const UserReportsPage: React.FC = () => {
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['user', 'reports'],
    queryFn: api.userReports,
  });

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
    } catch (err) {
      setDownloadError(parseApiError(err).message);
    } finally {
      setDownloadingId(null);
    }
  };

  if (query.isLoading) return <LoadingStatePanel label="Loading your PDF reports..." />;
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
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">My Reports</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Download real PDF inspection reports generated for your saved battery scans.
          </p>
        </div>
        <FileText className="w-5 h-5 text-cyan-400" />
      </div>

      {downloadError && <ErrorStatePanel message={downloadError} />}

      {reports.length === 0 ? (
        <EmptyDataPanel message="No PDF inspection reports exist for your account yet." />
      ) : (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] uppercase font-mono text-slate-400">
              <tr>
                <th className="px-4 py-3">Report Number</th>
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Verdict</th>
                <th className="px-4 py-3">Size</th>
                <th className="px-4 py-3">SHA-256</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3 text-right">Download</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#18233A]">
              {reports.map((report) => (
                <tr key={report.id} className="hover:bg-[#111A2C]">
                  <td className="px-4 py-3 font-mono text-cyan-300">{report.report_number}</td>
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
                  <td className="px-4 py-3 font-mono text-slate-400">{(report.file_size_bytes / 1024).toFixed(1)} KB</td>
                  <td className="px-4 py-3 font-mono text-slate-500">{report.sha256.slice(0, 12)}…</td>
                  <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                    {new Date(report.created_at).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      disabled={downloadingId === report.id}
                      onClick={() => void handleDownload(report.id, report.report_number)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded"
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
    </div>
  );
};
