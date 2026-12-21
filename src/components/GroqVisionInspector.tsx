import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api, parseApiError } from '../services/api';
import { ImageInspectionViewer } from './ImageInspectionViewer';
import { DetectionSummaryPanel } from './DetectionSummaryPanel';
import { ServiceStatusIndicator } from './ServiceStatusIndicator';
import {
  buildOverlayDetectionItems,
  computeComponentCounts,
  countLocalizedBoxes,
  deriveComponents,
  deriveOverallStatus,
  formatOverallConditionTitle,
  statusBadgeMeta,
  type DisplayStageStatus,
} from '../utils/detectionResults';
import type {
  GroqBatteryAnalysisResult,
  GroqVisionStatusResponse,
} from '../types/battguard';

const MAX_AI_IMAGE_BYTES = 4 * 1024 * 1024;
const ACCEPTED_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const ACCEPTED_EXT_RE = /\.(jpe?g|png|webp)$/i;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function validateSelectedImage(file: File): string | null {
  const mimeOk = ACCEPTED_MIME_TYPES.has((file.type || '').toLowerCase());
  const extOk = ACCEPTED_EXT_RE.test(file.name || '');
  if (!mimeOk && !extOk) {
    return 'Unsupported file format. Please upload a JPG, JPEG, PNG, or WEBP image.';
  }
  if (file.size === 0) {
    return 'The selected image file is empty.';
  }
  if (file.size > MAX_AI_IMAGE_BYTES) {
    return `Image size (${formatBytes(file.size)}) exceeds the 4.00 MB limit for Groq Vision inspection.`;
  }
  return null;
}

async function ensurePdfEmbeddableImageBlob(file: File): Promise<{ blob: Blob; filename: string }> {
  const lower = (file.type || '').toLowerCase();
  const extLower = (file.name || '').toLowerCase();
  if ((lower === 'image/jpeg' || lower === 'image/jpg' || lower === 'image/png') && !extLower.endsWith('.webp')) {
    return { blob: file, filename: file.name || 'battery-image.jpg' };
  }

  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 1024;
        canvas.height = img.naturalHeight || 768;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve({ blob: file, filename: file.name || 'battery-image.png' });
          return;
        }
        ctx.drawImage(img, 0, 0);
        canvas.toBlob(
          (pngBlob) => {
            URL.revokeObjectURL(url);
            if (pngBlob) {
              const baseName = (file.name || 'battery-image').replace(/\.[^.]+$/, '');
              resolve({ blob: pngBlob, filename: `${baseName}.png` });
            } else {
              resolve({ blob: file, filename: file.name || 'battery-image.png' });
            }
          },
          'image/png',
          0.95
        );
      } catch {
        URL.revokeObjectURL(url);
        resolve({ blob: file, filename: file.name || 'battery-image.png' });
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ blob: file, filename: file.name || 'battery-image.png' });
    };
    img.src = url;
  });
}

/**
 * Manual-only battery image inspection workbench sharing the exact same Groq Vision engine,
 * ImageInspectionViewer (zoom/pan/fullscreen/annotated export), and ComponentAnalysisPanel as Live Scan.
 * Strictly zero webcam access or live camera controls.
 */
export const GroqVisionInspector: React.FC = () => {
  const { user } = useAuth();
  const { pushToast } = useToast();

  const [groqStatus, setGroqStatus] = useState<GroqVisionStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  const [batterySerial, setBatterySerial] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewDims, setPreviewDims] = useState<{ width: number; height: number } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [showOverlayBoxes, setShowOverlayBoxes] = useState(true);
  const [showOverlayLabels, setShowOverlayLabels] = useState(true);
  const [selectedBoxKey, setSelectedBoxKey] = useState<string | null>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [progressStage, setProgressStage] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState(0);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [result, setResult] = useState<GroqBatteryAnalysisResult | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sidebarListRef = useRef<HTMLDivElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    previewUrlRef.current = previewUrl;
  }, [previewUrl]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const loadGroqStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const s = await api.groqAiStatus(true);
      setGroqStatus(s);
    } catch {
      setGroqStatus(null);
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGroqStatus();
  }, [loadGroqStatus]);

  const acceptImageFile = (file: File) => {
    const err = validateSelectedImage(file);
    if (err) {
      setUploadError(err);
      pushToast({ tone: 'error', title: 'Invalid image file', description: err });
      return;
    }
    if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    setPreviewDims(null);
    setSelectedBoxKey(null);
    setUploadError(null);
    setAnalysisError(null);
    setPdfError(null);
    setResult(null);
    setProgressPct(0);
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    acceptImageFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    acceptImageFile(file);
  };

  const handleRemoveImage = () => {
    if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    setSelectedFile(null);
    setPreviewUrl(null);
    setPreviewDims(null);
    setSelectedBoxKey(null);
    setUploadError(null);
    setAnalysisError(null);
    setPdfError(null);
    setResult(null);
    setProgressPct(0);
  };

  const handleAnalyzeBattery = async () => {
    if (!selectedFile || analyzing) return;
    if (previewDims && (previewDims.width < 32 || previewDims.height < 32)) {
      setAnalysisError(
        `Image dimensions (${previewDims.width}×${previewDims.height}px) are too small. Minimum size is 32×32px.`
      );
      return;
    }

    setAnalyzing(true);
    setAnalysisError(null);
    setPdfError(null);
    setSelectedBoxKey(null);
    setProgressPct(25);
    setProgressStage('Uploading photograph and verifying accessible Groq Vision model...');

    const stageTimer = window.setTimeout(() => {
      setProgressPct(70);
      setProgressStage('Running component localization and defect inspection via Groq Vision AI...');
    }, 900);

    try {
      const fd = new FormData();
      fd.append('file', selectedFile, selectedFile.name);
      if (batterySerial.trim()) {
        fd.append('battery_serial', batterySerial.trim());
      }
      const res = await api.analyzeBatteryWithGroq(fd);
      setProgressPct(100);
      setResult(res);
      void loadGroqStatus();

      const status = deriveOverallStatus(res);
      pushToast({
        tone: status === 'OK' ? 'success' : status === 'DEFECT' ? 'error' : 'warning',
        title: `Inspection complete · ${formatOverallConditionTitle(status)}`,
        description: `${res.components?.length ?? res.detected_components.length} component(s) analyzed`,
      });
    } catch (err) {
      const msg = parseApiError(err).message;
      setAnalysisError(msg);
      pushToast({ tone: 'error', title: 'Analysis failed', description: msg });
      void loadGroqStatus();
    } finally {
      window.clearTimeout(stageTimer);
      setProgressStage(null);
      setAnalyzing(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!result) return;
    setDownloadingPdf(true);
    setPdfError(null);
    try {
      let imageBlob: Blob | null = null;
      let imageFilename: string | null = null;
      if (selectedFile) {
        const prepared = await ensurePdfEmbeddableImageBlob(selectedFile);
        imageBlob = prepared.blob;
        imageFilename = prepared.filename;
      }
      const pdfBlob = await api.downloadGroqReportPdf({
        analysis: result,
        imageBlob,
        imageFilename,
      });
      const url = URL.createObjectURL(pdfBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `battguard-ai-report-${result.analysis_id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      pushToast({ tone: 'success', title: 'PDF inspection report downloaded' });
    } catch (err) {
      const msg = parseApiError(err).message;
      setPdfError(msg);
      pushToast({ tone: 'error', title: 'PDF export failed', description: msg });
    } finally {
      setDownloadingPdf(false);
    }
  };

  const components = useMemo(() => (result ? deriveComponents(result) : []), [result]);
  const counts = useMemo(() => computeComponentCounts(components), [components]);
  const overlayItems = useMemo(() => buildOverlayDetectionItems(result, components), [components, result]);
  const localizedBoxCount = useMemo(() => countLocalizedBoxes(overlayItems), [overlayItems]);

  const stageStatus: DisplayStageStatus = useMemo(() => {
    if (analyzing) return 'PROCESSING';
    if (analysisError) return 'ERROR';
    if (result) return deriveOverallStatus(result);
    return 'IDLE';
  }, [analysisError, analyzing, result]);

  const stageBadge = statusBadgeMeta(stageStatus);
  const overallCondition = result ? formatOverallConditionTitle(deriveOverallStatus(result)) : null;

  const handleSelectItem = useCallback((key: string | null) => {
    setSelectedBoxKey(key);
    if (!key) return;
    const el = sidebarListRef.current?.querySelector(`[data-det-key="${key}"]`);
    if (el && 'scrollIntoView' in el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, []);

  return (
    <div className="space-y-5">
      {/* Hidden File Input (Strictly manual photo upload — zero camera capture) */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
        onChange={handleFileInput}
        className="hidden"
      />

      {/* AI Service Status Strip */}
      <ServiceStatusIndicator
        compact
        refreshing={statusLoading}
        onRefresh={() => void loadGroqStatus()}
        items={[
          {
            key: 'pipeline',
            label: 'SOURCE',
            value: 'MANUAL UPLOAD',
            state: selectedFile ? 'online' : 'idle',
          },
          {
            key: 'ai',
            label: 'GROQ VISION',
            value: statusLoading
              ? 'CHECKING'
              : groqStatus?.accessible
                ? groqStatus.selected_model || 'READY'
                : 'UNAVAILABLE',
            state: statusLoading ? 'checking' : groqStatus?.accessible ? 'online' : 'degraded',
            detail: groqStatus?.detail,
          },
          {
            key: 'file',
            label: 'IMAGE',
            value: selectedFile
              ? `${formatBytes(selectedFile.size)}${previewDims ? ` · ${previewDims.width}×${previewDims.height}` : ''}`
              : 'NONE SELECTED',
            state: selectedFile ? 'active' : 'idle',
          },
        ]}
      />

      {/* 2-Panel Upload Controls + Interactive Visual Viewport + Component Intelligence */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left/Center Inspection Workbench (8 cols) */}
        <div className="xl:col-span-8 space-y-3.5">
          {/* Input & Action Toolbar */}
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-100 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] disabled:opacity-50 rounded-md whitespace-nowrap"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-cyan-400" />
                  {selectedFile ? 'Replace Image' : 'Browse Image'}
                </button>

                {selectedFile && (
                  <button
                    type="button"
                    disabled={analyzing}
                    onClick={handleRemoveImage}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/35 disabled:opacity-50 rounded-md whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove Image
                  </button>
                )}

                <button
                  type="button"
                  disabled={!selectedFile || analyzing}
                  onClick={() => void handleAnalyzeBattery()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md whitespace-nowrap"
                >
                  {analyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  {analyzing ? 'Analyzing Battery...' : 'Analyze Battery'}
                </button>
              </div>

              <div className="flex items-center gap-2 text-xs">
                <label htmlFor="groq-battery-serial" className="text-slate-400 whitespace-nowrap">
                  Pack Serial
                </label>
                <input
                  id="groq-battery-serial"
                  type="text"
                  placeholder="BG-CELL-2026-041"
                  value={batterySerial}
                  onChange={(e) => setBatterySerial(e.target.value)}
                  disabled={analyzing}
                  className="w-40 px-2.5 py-1.5 text-xs font-mono bg-[#0A101D] border border-[#253554] rounded-md text-cyan-300"
                />
              </div>
            </div>

            {analyzing && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px] font-mono text-cyan-300">
                  <span>{progressStage || 'Processing image...'}</span>
                  <span className="tabular-nums">{progressPct}%</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-[#070B14] overflow-hidden border border-[#1E2B45]">
                  <div
                    className="h-full bg-cyan-400 transition-[width] duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {uploadError && (
            <div className="p-3 rounded-md bg-red-950/30 border border-red-500/40 text-xs text-red-200 flex items-start gap-2">
              <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{uploadError}</span>
            </div>
          )}

          {analysisError && (
            <div className="px-4 py-2.5 rounded-md bg-red-950/30 border border-red-500/40 text-xs text-red-200 flex items-center justify-between gap-3">
              <span>{analysisError}</span>
              {selectedFile && (
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() => void handleAnalyzeBattery()}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-100 whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3" />
                  Retry
                </button>
              )}
            </div>
          )}

          {/* Main Zoomable ImageInspectionViewer */}
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[#1E2B45] bg-[#0A101D] flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-200">
                <ImageIcon className="w-3.5 h-3.5 text-cyan-400" />
                {selectedFile ? selectedFile.name : 'Visual Inspection Stage'}
              </span>

              <div className="flex items-center gap-2.5 text-[11px] font-mono tabular-nums">
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-semibold ${stageBadge.box}`}
                >
                  <stageBadge.Icon
                    className={`w-3 h-3 ${stageStatus === 'PROCESSING' ? 'animate-spin' : ''}`}
                  />
                  {stageBadge.label}
                </span>
                {previewDims && (
                  <span className="text-slate-400">
                    {previewDims.width}×{previewDims.height}
                  </span>
                )}
              </div>
            </div>

            {!previewUrl ? (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                }}
                onDrop={handleDrop}
                className={`aspect-video flex flex-col items-center justify-center p-8 text-center transition-colors border-2 border-dashed m-4 rounded-md bg-tech-grid ${
                  dragActive
                    ? 'border-cyan-400 bg-cyan-500/10'
                    : 'border-[#2C3E63] bg-[#060911] hover:border-cyan-500/50'
                }`}
              >
                <UploadCloud className="w-10 h-10 text-cyan-400 mb-3" />
                <div className="text-sm font-medium text-slate-200">
                  Drag and drop a battery photograph here
                </div>
                <p className="text-xs text-slate-400 mt-1 mb-5 max-w-sm">
                  Supports JPG, JPEG, PNG, and WEBP up to 4.00 MB. Runs Groq Vision localization and defect inspection.
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md whitespace-nowrap"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  Upload Photo
                </button>
              </div>
            ) : (
              <ImageInspectionViewer
                imageUrl={previewUrl}
                imageAlt="Uploaded battery inspection preview"
                mediaWidth={previewDims?.width ?? 0}
                mediaHeight={previewDims?.height ?? 0}
                overlayItems={overlayItems}
                selectedKey={selectedBoxKey}
                onSelectKey={handleSelectItem}
                showBoxes={showOverlayBoxes}
                onToggleBoxes={() => setShowOverlayBoxes((v) => !v)}
                showLabels={showOverlayLabels}
                onToggleLabels={() => setShowOverlayLabels((v) => !v)}
                downloadFilename={
                  result
                    ? `battguard-annotated-${result.battery_serial || result.analysis_id}`
                    : 'battguard-preview'
                }
                onImageLoadDims={setPreviewDims}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                }}
                onDrop={handleDrop}
                dragActive={dragActive}
                bottomLeftLegend={
                  showOverlayBoxes && localizedBoxCount > 0 ? (
                    <div className="px-2.5 py-1 rounded bg-[#060911]/90 border border-[#253554] text-[10px] font-mono text-slate-300 flex items-center gap-3 backdrop-blur-sm">
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2 h-2 rounded-sm bg-emerald-500" />
                        OK
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2 h-2 rounded-sm bg-red-500" />
                        DEFECT
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2 h-2 rounded-sm bg-amber-500" />
                        NEEDS_REVIEW
                      </span>
                      <span className="text-slate-400 tabular-nums">{localizedBoxCount} boxes</span>
                    </div>
                  ) : null
                }
              />
            )}

            {/* Summary Stats Bar Below Image */}
            {result && (
              <div className="px-4 py-2.5 border-t border-[#1E2B45] bg-[#0A101D] grid grid-cols-2 sm:grid-cols-6 gap-3 text-[11px] font-mono tabular-nums">
                <div>
                  <div className="text-slate-500">Condition</div>
                  <div className={`font-semibold ${stageBadge.text}`}>{overallCondition}</div>
                </div>
                <div>
                  <div className="text-slate-500">Components</div>
                  <div className="text-slate-200 font-semibold">{counts.total}</div>
                </div>
                <div>
                  <div className="text-slate-500">Verified OK</div>
                  <div className="text-emerald-400 font-semibold">{counts.ok}</div>
                </div>
                <div>
                  <div className="text-slate-500">Defects</div>
                  <div className="text-red-400 font-semibold">{counts.defect}</div>
                </div>
                <div>
                  <div className="text-slate-500">Needs Review</div>
                  <div className="text-amber-400 font-semibold">{counts.review}</div>
                </div>
                <div>
                  <div className="text-slate-500">Timestamp</div>
                  <div className="text-slate-300 truncate">{new Date(result.analyzed_at).toLocaleTimeString()}</div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: AI Component Intelligence Sidebar (4 cols) */}
        <div className="xl:col-span-4">
          <DetectionSummaryPanel
            result={result}
            components={components}
            localizedBoxCount={localizedBoxCount}
            selectedBoxKey={selectedBoxKey}
            onSelectBoxKey={setSelectedBoxKey}
            modelLabel={groqStatus?.selected_model}
            emptyTitle="Ready for Image Inspection"
            emptyDescription="Upload a battery image and click Analyze Battery to detect components, draw zoomable bounding boxes, classify defects, and export PDF reports."
            listRef={sidebarListRef}
          />
        </div>
      </div>

      {/* Recommendations & PDF Inspection Report */}
      {result && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-5 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-100">AI Recommendations</h2>
            {result.recommendations.length === 0 ? (
              <p className="text-xs text-slate-400">No additional action items returned.</p>
            ) : (
              <ol className="space-y-2 p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md text-xs text-slate-300 list-decimal list-inside">
                {result.recommendations.map((rec, idx) => (
                  <li key={idx} className="leading-relaxed">
                    {rec}
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="lg:col-span-7 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2B45] pb-3">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-cyan-400" />
                <h2 className="text-sm font-semibold text-slate-100">Inspection Report (PDF)</h2>
              </div>

              <button
                type="button"
                disabled={downloadingPdf}
                onClick={() => void handleDownloadPdf()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 rounded-md whitespace-nowrap"
              >
                {downloadingPdf ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {downloadingPdf ? 'Generating PDF...' : 'Download PDF Report'}
              </button>
            </div>

            <div className="grid sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                <div className="text-[11px] text-slate-400">Inspection Date &amp; Time</div>
                <div className="font-mono text-slate-200 tabular-nums mt-0.5">
                  {new Date(result.analyzed_at).toLocaleString()}
                </div>
              </div>
              <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                <div className="text-[11px] text-slate-400">Report ID</div>
                <div className="font-mono text-cyan-300 mt-0.5 truncate">{result.analysis_id}</div>
              </div>
              <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                <div className="text-[11px] text-slate-400">Verified AI Model</div>
                <div className="font-mono text-slate-200 mt-0.5 truncate">{result.model}</div>
              </div>
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed">
              Exported PDF embeds both the original photograph and the annotated detection image with bounding boxes,
              component names, confidence percentages, defect descriptions, overall result, and timestamp.
            </p>

            {result.saved_to_account ? (
              <div className="p-3 rounded-md bg-emerald-950/20 border border-emerald-500/35 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-emerald-200">Saved to your Neon DB inspection history &amp; reports.</span>
                <div className="flex items-center gap-2">
                  <Link
                    to="/user/inspections"
                    className="px-2.5 py-1 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] text-slate-200 rounded"
                  >
                    Inspections
                  </Link>
                  <Link
                    to="/user/reports"
                    className="px-2.5 py-1 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] text-slate-200 rounded"
                  >
                    Reports
                  </Link>
                </div>
              </div>
            ) : (
              <div className="p-3 rounded-md bg-[#0A101D] border border-[#1E2B45] flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-300">
                  {user
                    ? 'Temporary inspection output (database record was not persisted).'
                    : 'Public guest session — analysis is not saved permanently to database history.'}
                </span>
                {!user && (
                  <Link to="/login" className="text-cyan-300 hover:text-cyan-200 font-medium">
                    Sign in to save future scans
                  </Link>
                )}
              </div>
            )}

            {pdfError && (
              <div className="p-3 rounded-md bg-red-950/30 border border-red-500/40 text-xs text-red-200 flex items-start gap-2">
                <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{pdfError}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
