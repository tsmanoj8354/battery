import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, parseApiError } from '../services/api';
import type {
  GroqBatteryAnalysisResult,
  GroqDefectSeverity,
  GroqInspectionStatus,
  GroqVisionStatusResponse,
} from '../types/battguard';

const MAX_AI_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB limit for Groq base64 vision requests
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

  // Convert WEBP (or non-JPEG/PNG MIME) to PNG via offscreen canvas so PDFKit embeds it natively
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

function getStatusStyles(status: GroqInspectionStatus) {
  if (status === 'POTENTIALLY_OK') {
    return {
      container: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
      label: 'POTENTIALLY OK',
      description: 'No obvious defects observed in visible areas.',
      Icon: CheckCircle2,
    };
  }
  if (status === 'DEFECT_SUSPECTED') {
    return {
      container: 'border-red-500/40 bg-red-500/10 text-red-300',
      label: 'DEFECT SUSPECTED',
      description: 'Visible anomalies or suspected defects require immediate verification.',
      Icon: XCircle,
    };
  }
  return {
    container: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
    label: 'NEEDS REVIEW',
    description: 'Manual human inspection is needed to confirm battery condition.',
    Icon: AlertTriangle,
  };
}

function getSeverityTextClass(severity: GroqDefectSeverity): string {
  if (severity === 'HIGH') return 'text-red-400';
  if (severity === 'MEDIUM') return 'text-amber-400';
  if (severity === 'LOW') return 'text-cyan-400';
  return 'text-slate-400';
}

export const GroqVisionInspector: React.FC = () => {
  const { user } = useAuth();
  const [groqStatus, setGroqStatus] = useState<GroqVisionStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  const [batterySerial, setBatterySerial] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');

  const [analyzing, setAnalyzing] = useState(false);
  const [progressStage, setProgressStage] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [result, setResult] = useState<GroqBatteryAnalysisResult | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    previewUrlRef.current = previewUrl;
  }, [previewUrl]);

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

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
      if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, [stopCamera]);

  const refreshVideoDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const cams = devs.filter((d) => d.kind === 'videoinput');
      setVideoDevices(cams);
      if (cams.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(cams[0].deviceId);
      }
    } catch {
      // ignore enumeration errors
    }
  }, [selectedDeviceId]);

  const startCamera = async (deviceIdOverride?: string) => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera access is unavailable in this browser. Upload an image instead.');
      return;
    }
    try {
      stopCamera();
      const targetId = deviceIdOverride ?? selectedDeviceId;
      const constraint: MediaTrackConstraints = targetId
        ? { deviceId: { exact: targetId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } };
      const stream = await navigator.mediaDevices.getUserMedia({ video: constraint, audio: false });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      void refreshVideoDevices();
    } catch {
      setCameraError('Unable to access camera. Check browser permissions or upload an image file.');
    }
  };

  const acceptImageFile = (file: File) => {
    const err = validateSelectedImage(file);
    if (err) {
      setUploadError(err);
      return;
    }
    if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    // Store preview WITHOUT triggering automatic AI analysis
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    setUploadError(null);
    setAnalysisError(null);
    setPdfError(null);
    setResult(null);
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

  const handleCapturePhoto = () => {
    if (!videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          setCameraError('Unable to capture frame from camera. Please try again.');
          return;
        }
        const captured = new File([blob], `battery-camera-${Date.now()}.jpg`, { type: 'image/jpeg' });
        acceptImageFile(captured);
        stopCamera();
        setCameraOpen(false);
      },
      'image/jpeg',
      0.92
    );
  };

  const handleRemoveImage = () => {
    if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    setSelectedFile(null);
    setPreviewUrl(null);
    setUploadError(null);
    setAnalysisError(null);
    setPdfError(null);
    setResult(null);
  };

  const handleAnalyzeBattery = async () => {
    if (!selectedFile || analyzing) return;
    setAnalyzing(true);
    setAnalysisError(null);
    setPdfError(null);
    setProgressStage('Validating image payload and checking accessible Groq vision models...');

    const stageTimer = window.setTimeout(() => {
      setProgressStage('Sending battery photograph to Groq Vision API for defect inspection...');
    }, 1100);

    try {
      const fd = new FormData();
      fd.append('file', selectedFile, selectedFile.name);
      if (batterySerial.trim()) {
        fd.append('battery_serial', batterySerial.trim());
      }
      const res = await api.analyzeBatteryWithGroq(fd);
      setResult(res);
      void loadGroqStatus();
    } catch (err) {
      setAnalysisError(parseApiError(err).message);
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
    } catch (err) {
      setPdfError(parseApiError(err).message);
    } finally {
      setDownloadingPdf(false);
    }
  };

  const statusMeta = result ? getStatusStyles(result.inspection_status) : null;

  return (
    <div className="space-y-6">
      {/* Workflow Step Bar + Groq Service Readiness */}
      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className={selectedFile ? 'text-cyan-300 font-medium' : 'text-slate-200 font-medium'}>
            1. Upload Photo
          </span>
          <span className="text-slate-600">/</span>
          <span className={analyzing ? 'text-cyan-300 font-medium' : result ? 'text-slate-200 font-medium' : 'text-slate-400'}>
            2. AI Analysis
          </span>
          <span className="text-slate-600">/</span>
          <span className={result ? 'text-cyan-300 font-medium' : 'text-slate-400'}>
            3. AI Output
          </span>
          <span className="text-slate-600">/</span>
          <span className={result ? 'text-slate-200 font-medium' : 'text-slate-400'}>
            4. Inspection Report
          </span>
        </div>

        <div className="flex items-center gap-3 text-xs">
          {statusLoading ? (
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
              Checking Groq Vision service...
            </span>
          ) : groqStatus?.accessible && groqStatus.selected_model ? (
            <span className="inline-flex items-center gap-2 text-emerald-300">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              <span>
                Groq Vision Ready · <span className="font-mono text-slate-200">{groqStatus.selected_model}</span>
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-2 text-amber-300">
              <span className="w-2 h-2 rounded-full bg-amber-400" />
              <span>{groqStatus?.detail || 'Groq Vision requires GROQ_API_KEY configuration.'}</span>
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadGroqStatus()}
            title="Refresh Groq Vision model availability"
            className="p-1.5 text-slate-400 hover:text-slate-100 bg-[#0A101D] border border-[#1E2B45] rounded-md"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${statusLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Main Two-Column Inspection Workbench */}
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: 1. PHOTO UPLOAD & 2. ANALYZE BATTERY */}
        <div className="lg:col-span-5 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2B45] pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">1. Battery Photo Input</h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                JPG, JPEG, PNG, or WEBP up to 4 MB. Upload waits for manual trigger.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (cameraOpen) {
                  stopCamera();
                  setCameraOpen(false);
                } else {
                  setCameraOpen(true);
                  void refreshVideoDevices();
                }
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                cameraOpen
                  ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                  : 'bg-[#121B2D] border-[#253554] text-slate-200 hover:bg-[#18233A]'
              }`}
            >
              <Camera className="w-3.5 h-3.5" />
              {cameraOpen ? 'Close Camera' : 'Capture from Camera'}
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            onChange={handleFileInput}
            className="hidden"
          />

          {/* Camera Capture Drawer */}
          {cameraOpen && (
            <div className="bg-[#0A101D] border border-[#1E2B45] rounded-md p-3 space-y-3">
              <div className="relative aspect-video bg-[#070B14] border border-[#1E2B45] rounded-md overflow-hidden flex items-center justify-center">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className={`w-full h-full object-contain ${cameraActive ? 'block' : 'hidden'}`}
                />
                {!cameraActive && (
                  <div className="text-center p-4 space-y-2">
                    <Camera className="w-7 h-7 text-slate-500 mx-auto" />
                    <p className="text-xs text-slate-400">
                      {cameraError || 'Start your camera to capture a battery photograph.'}
                    </p>
                  </div>
                )}
              </div>
              <canvas ref={canvasRef} className="hidden" />

              <div className="flex flex-wrap items-center gap-2">
                {videoDevices.length > 0 && (
                  <select
                    value={selectedDeviceId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedDeviceId(nextId);
                      if (cameraActive) void startCamera(nextId);
                    }}
                    aria-label="Select camera device"
                    className="px-2.5 py-1.5 text-xs bg-[#0D1422] border border-[#253554] rounded-md text-slate-200 max-w-[200px]"
                  >
                    {videoDevices.map((dev, idx) => (
                      <option key={dev.deviceId || idx} value={dev.deviceId}>
                        {dev.label || `Camera ${idx + 1}`}
                      </option>
                    ))}
                  </select>
                )}

                {!cameraActive ? (
                  <button
                    type="button"
                    onClick={() => void startCamera()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded-md"
                  >
                    <Camera className="w-3.5 h-3.5 text-cyan-400" />
                    Start Camera
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleCapturePhoto}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      Capture Photo
                    </button>
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 bg-[#121B2D] border border-[#253554] rounded-md"
                    >
                      <Square className="w-3.5 h-3.5" />
                      Stop
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Drag-and-Drop Dropzone OR Uploaded Image Preview */}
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
              className={`border border-dashed rounded-md p-8 text-center transition-colors ${
                dragActive
                  ? 'border-cyan-400 bg-cyan-500/10'
                  : 'border-[#2C3E63] bg-[#0A101D] hover:border-cyan-500/50'
              }`}
            >
              <UploadCloud className="w-8 h-8 text-cyan-400 mx-auto mb-3" />
              <div className="text-sm font-medium text-slate-200">
                Drag and drop battery image here
              </div>
              <p className="text-xs text-slate-400 mt-1 mb-4">
                Supports JPG, JPEG, PNG, and WEBP (maximum 4.0 MB)
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                Upload Photo
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="bg-[#070B14] border border-[#1E2B45] rounded-md overflow-hidden">
                <img
                  src={previewUrl}
                  alt="Uploaded battery preview"
                  className="w-full max-h-[340px] object-contain mx-auto"
                />
              </div>

              {selectedFile && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#0A101D] border border-[#1E2B45] rounded-md text-xs">
                  <div className="min-w-0">
                    <div className="font-mono text-slate-200 truncate">{selectedFile.name}</div>
                    <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                      {formatBytes(selectedFile.size)} · {selectedFile.type || 'image'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={analyzing}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] disabled:opacity-50 rounded-md"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Replace Image
                    </button>
                    <button
                      type="button"
                      disabled={analyzing}
                      onClick={handleRemoveImage}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/35 disabled:opacity-50 rounded-md"
                    >
                      <Trash2 className="w-3 h-3" />
                      Remove
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {uploadError && (
            <div className="p-3 rounded-md bg-red-950/30 border border-red-500/40 text-xs text-red-200 flex items-start gap-2">
              <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{uploadError}</span>
            </div>
          )}

          {/* Optional Battery Serial + Manual Trigger */}
          <div className="pt-2 border-t border-[#1E2B45] space-y-3">
            <div>
              <label htmlFor="groq-battery-serial" className="block text-[11px] font-medium text-slate-400 mb-1">
                Battery Serial / Pack ID (Optional)
              </label>
              <input
                id="groq-battery-serial"
                type="text"
                placeholder="e.g. BG-CELL-2026-041"
                value={batterySerial}
                onChange={(e) => setBatterySerial(e.target.value)}
                disabled={analyzing}
                className="w-full px-3 py-2 text-xs font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>

            <button
              type="button"
              disabled={!selectedFile || analyzing}
              onClick={() => void handleAnalyzeBattery()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold tracking-wide text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md transition-colors"
            >
              {analyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              {analyzing ? 'ANALYZING BATTERY...' : 'ANALYZE BATTERY'}
            </button>

            {progressStage && (
              <div className="p-3 rounded-md bg-cyan-950/25 border border-cyan-500/35 text-xs text-cyan-200 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400 shrink-0" />
                <span>{progressStage}</span>
              </div>
            )}

            {analysisError && (
              <div className="p-3 rounded-md bg-red-950/30 border border-red-500/40 text-xs text-red-200 flex items-start gap-2">
                <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-semibold text-red-300">AI Analysis Failed</div>
                  <div>{analysisError}</div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: 3. AI OUTPUT DASHBOARD (A-H) & 4. INSPECTION REPORT */}
        <div className="lg:col-span-7 space-y-6">
          {!result ? (
            <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-8 text-center space-y-3">
              <Eye className="w-8 h-8 text-slate-600 mx-auto" />
              <div className="text-sm font-semibold text-slate-200">AI Output & Inspection Report</div>
              <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                Upload or capture a battery photograph, review the preview, and click{' '}
                <span className="font-semibold text-cyan-300">ANALYZE BATTERY</span> to run live Groq Vision defect inspection.
              </p>
              <div className="grid sm:grid-cols-3 gap-3 pt-4 text-left text-[11px] text-slate-400">
                <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                  <div className="font-medium text-slate-200 mb-1">Defects Checked</div>
                  Terminals, corrosion, cracks, connectors, insulation, and orientation errors.
                </div>
                <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                  <div className="font-medium text-slate-200 mb-1">Verified Models</div>
                  Dynamically checks Groq&apos;s official model listing before running inference.
                </div>
                <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                  <div className="font-medium text-slate-200 mb-1">PDF Report Export</div>
                  Exports report with embedded image, defect breakdown, severity, and review warnings.
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* AI OUTPUT DASHBOARD */}
              <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2B45] pb-3">
                  <h2 className="text-sm font-semibold text-slate-100">3. AI Inspection Output</h2>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                    ID: {result.analysis_id}
                  </span>
                </div>

                {/* A. Inspection Status + F. Confidence + G. Image Quality */}
                <div className="grid sm:grid-cols-3 gap-3">
                  {statusMeta && (
                    <div className={`sm:col-span-2 p-3.5 rounded-md border flex items-start gap-3 ${statusMeta.container}`}>
                      <statusMeta.Icon className="w-5 h-5 shrink-0 mt-0.5" />
                      <div>
                        <div className="text-[11px] opacity-80">Inspection Status</div>
                        <div className="text-base font-bold font-mono tracking-tight">{statusMeta.label}</div>
                        <div className="text-xs opacity-90 mt-0.5">{statusMeta.description}</div>
                      </div>
                    </div>
                  )}

                  <div className="p-3.5 bg-[#0A101D] border border-[#1E2B45] rounded-md space-y-2 text-xs">
                    <div>
                      <div className="text-[11px] text-slate-400">Image Quality</div>
                      <div
                        className={`font-mono font-semibold mt-0.5 ${
                          result.image_quality === 'GOOD' ? 'text-emerald-400' : 'text-amber-400'
                        }`}
                      >
                        {result.image_quality}
                      </div>
                    </div>
                    <div className="pt-2 border-t border-[#162136]">
                      <div className="text-[11px] text-slate-400">Confidence</div>
                      <div className="font-mono font-semibold text-slate-200 tabular-nums mt-0.5">
                        {result.confidence !== null
                          ? `${(result.confidence * 100).toFixed(1)}%`
                          : 'Not provided'}
                      </div>
                    </div>
                  </div>
                </div>

                {/* H. Human Review Indicator & Warning */}
                <div
                  className={`p-3.5 rounded-md border flex items-start gap-3 text-xs ${
                    result.human_review_required
                      ? 'bg-red-950/25 border-red-500/40 text-red-100'
                      : 'bg-amber-950/20 border-amber-500/35 text-amber-100'
                  }`}
                >
                  <ShieldAlert
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      result.human_review_required ? 'text-red-400' : 'text-amber-400'
                    }`}
                  />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      {result.human_review_required
                        ? 'Human Review Required'
                        : 'Human Verification Advisory'}
                    </div>
                    <p className="text-slate-300 leading-relaxed">{result.human_review_reason}</p>
                  </div>
                </div>

                {/* B. Inspection Summary */}
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-300">Inspection Summary</div>
                  <p className="text-xs text-slate-300 leading-relaxed p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                    {result.inspection_summary}
                  </p>
                </div>

                {/* C. Detected Components */}
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-300">
                    Detected Components ({result.detected_components.length})
                  </div>
                  {result.detected_components.length === 0 ? (
                    <p className="text-xs text-slate-500">No components explicitly identified.</p>
                  ) : (
                    <div className="grid sm:grid-cols-2 gap-2">
                      {result.detected_components.map((component, idx) => (
                        <div
                          key={`${component}-${idx}`}
                          className="px-3 py-2 bg-[#0A101D] border border-[#1E2B45] rounded-md text-xs text-slate-200 flex items-center gap-2"
                        >
                          <ScanLine className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                          <span>{component}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* D. Detected Defects */}
                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-300">
                    Detected Defects ({result.detected_defects.length})
                  </div>
                  {result.detected_defects.length === 0 ? (
                    <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md text-xs text-emerald-300">
                      No visible defects suspected in the analyzed battery image.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {result.detected_defects.map((defect, idx) => (
                        <div
                          key={`${defect.name}-${idx}`}
                          className="p-3.5 bg-[#0A101D] border border-[#1E2B45] rounded-md space-y-1.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-100">{defect.name}</span>
                            <span className={`font-mono font-semibold ${getSeverityTextClass(defect.severity)}`}>
                              SEVERITY: {defect.severity}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Location: <span className="text-slate-200">{defect.location}</span>
                          </div>
                          <p className="text-slate-300 leading-relaxed">{defect.explanation}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* E. AI Recommendations */}
                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-300">AI Recommendations</div>
                  <ol className="space-y-1.5 p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md text-xs text-slate-300 list-decimal list-inside">
                    {result.recommendations.map((rec, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {rec}
                      </li>
                    ))}
                  </ol>
                </div>
              </div>

              {/* 4. INSPECTION REPORT (PDF) */}
              <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2B45] pb-3">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-cyan-400" />
                    <h2 className="text-sm font-semibold text-slate-100">4. Inspection Report (PDF)</h2>
                  </div>

                  <button
                    type="button"
                    disabled={downloadingPdf}
                    onClick={() => void handleDownloadPdf()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 rounded-md"
                  >
                    {downloadingPdf ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    {downloadingPdf ? 'Generating PDF...' : 'Download PDF'}
                  </button>
                </div>

                <div className="grid sm:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                    <div className="text-[11px] text-slate-400">Inspection Date & Time</div>
                    <div className="font-mono text-slate-200 tabular-nums mt-0.5">
                      {new Date(result.analyzed_at).toLocaleString()}
                    </div>
                  </div>
                  <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                    <div className="text-[11px] text-slate-400">Verified AI Model</div>
                    <div className="font-mono text-slate-200 mt-0.5 truncate">{result.model}</div>
                  </div>
                </div>

                <div className="text-[11px] text-slate-400">
                  Exported PDF includes the uploaded photograph, verified AI model name, inspection date and time,
                  status, detected defects with severity, observations, recommendations, and human review warning. This
                  automated visual check is an inspection aid and not a certified industrial defect detector.
                </div>

                {result.saved_to_account ? (
                  <div className="p-3 rounded-md bg-emerald-950/20 border border-emerald-500/35 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-emerald-200">
                      Saved to your account inspection history &amp; reports.
                    </span>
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
            </>
          )}
        </div>
      </div>
    </div>
  );
};
