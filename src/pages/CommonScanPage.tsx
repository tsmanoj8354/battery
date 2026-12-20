import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Save,
  ScanLine,
  ShieldAlert,
  Square,
  Trash2,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import { api, parseApiError } from '../services/api';
import { ServiceStateNotice, StatusLabel } from '../components/ServiceState';
import type { DetectionResult, GuestScanResponse, UserScanResponse } from '../types/battguard';

type ScanResult = GuestScanResponse | UserScanResponse;

function isUserScanResult(result: ScanResult): result is UserScanResponse {
  return 'saved_to_account' in result && result.saved_to_account === true;
}

export const CommonScanPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const { user, pendingGuestScan, setPendingGuestScan } = useAuth();
  const { backendOnline, readiness, setCameraStatus } = useStation();

  const initialTab = searchParams.get('mode') === 'upload' ? 'upload' : 'camera';
  const [mode, setMode] = useState<'camera' | 'upload'>(initialTab);
  const [batterySerial, setBatterySerial] = useState('');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  // Guest-to-user explicit claim confirmation state
  const [claimSerial, setClaimSerial] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimSuccess, setClaimSuccess] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  // Ephemeral anonymized guest session token kept strictly in JS memory for the current tab
  const guestSessionTokenRef = useRef<string | null>(null);

  useEffect(() => {
    previewUrlRef.current = previewUrl;
  }, [previewUrl]);

  useEffect(() => {
    const requested = searchParams.get('mode');
    if (requested === 'upload' || requested === 'camera') {
      setMode(requested);
    }
  }, [searchParams]);

  const refreshVideoDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === 'videoinput');
      setVideoDevices(cams);
      if (cams.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(cams[0].deviceId);
      }
    } catch {
      // ignore enumeration errors
    }
  }, [selectedDeviceId]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setCameraStatus('disconnected');
  }, [setCameraStatus]);

  useEffect(() => {
    void refreshVideoDevices();
  }, [refreshVideoDevices]);

  useEffect(() => {
    return () => {
      stopCamera();
      if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, [stopCamera]);

  const startCamera = async (deviceIdOverride?: string) => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera API is unavailable in this browser context. Use Image Upload instead.');
      setCameraStatus('error');
      return;
    }
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      const targetId = deviceIdOverride ?? selectedDeviceId;
      const videoConstraint: MediaTrackConstraints = targetId
        ? { deviceId: { exact: targetId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } };
      const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      setCameraStatus('connected');
      void refreshVideoDevices();
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Unable to access webcam.');
      setCameraStatus('error');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (previewUrl && previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    setResult(null);
    setScanError(null);
  };

  const runScanWithBlob = async (blob: Blob, filename: string) => {
    setScanError(null);
    setClaimSuccess(null);
    setScanning(true);
    try {
      const fd = new FormData();
      fd.append('file', blob, filename);
      if (batterySerial.trim()) {
        fd.append('battery_serial', batterySerial.trim());
      }
      if (user) {
        const res = await api.userScan(fd);
        setResult(res);
      } else {
        if (guestSessionTokenRef.current) {
          fd.append('guest_session_token', guestSessionTokenRef.current);
        }
        const res = await api.publicScan(fd);
        guestSessionTokenRef.current = res.guest_session_token;
        setResult(res);
        setPendingGuestScan(res);
      }
    } catch (err) {
      setScanError(parseApiError(err).message);
    } finally {
      setScanning(false);
    }
  };

  const handleCaptureAndScan = async () => {
    if (!videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    if (previewUrl && previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(dataUrl);

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          setScanError('Failed to capture camera frame.');
          return;
        }
        void runScanWithBlob(blob, `capture-${Date.now()}.jpg`);
      },
      'image/jpeg',
      0.92
    );
  };

  const handleUploadScan = async () => {
    if (!selectedFile) {
      setScanError('Select a JPEG, PNG, or WebP battery image first.');
      return;
    }
    await runScanWithBlob(selectedFile, selectedFile.name);
  };

  const handleDownloadPdf = async (reportId: string, reportNumber: string) => {
    setDownloadingPdf(true);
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
      setScanError(parseApiError(err).message);
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleClaimGuestScan = async () => {
    if (!pendingGuestScan) return;
    setClaimError(null);
    setClaiming(true);
    try {
      const saved = await api.claimGuestScan({
        guest_claim_token: pendingGuestScan.guest_claim_token,
        battery_serial: claimSerial.trim() || pendingGuestScan.battery_serial || undefined,
        confirm_save: true,
      });
      setPendingGuestScan(null);
      setResult(saved);
      setClaimSuccess(`Saved guest scan to your account as report ${saved.report_number}.`);
    } catch (err) {
      setClaimError(parseApiError(err).message);
    } finally {
      setClaiming(false);
    }
  };

  const handleDiscardGuestScan = async (claimToken?: string) => {
    const tokenToDelete = claimToken ?? pendingGuestScan?.guest_claim_token;
    setPendingGuestScan(null);
    setClaimError(null);
    if (tokenToDelete) {
      try {
        await api.publicDiscard(tokenToDelete);
      } catch {
        // Auto-retention policy still deletes any remaining expired file server-side
      }
    }
    if (result && !isUserScanResult(result)) {
      setResult(null);
      if (previewUrl && previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      setSelectedFile(null);
    }
  };

  const statusTone = (status: 'PASS' | 'FAIL' | 'HOLD') => {
    if (status === 'PASS') return 'text-emerald-400 border-emerald-500/40 bg-emerald-500/10';
    if (status === 'FAIL') return 'text-red-400 border-red-500/40 bg-red-500/10';
    return 'text-amber-400 border-amber-500/40 bg-amber-500/10';
  };

  const renderOverlayBox = (det: DetectionResult, idx: number) => {
    const [x1, y1, x2, y2] = det.bbox_xyxy;
    const isOk = det.verification_status === 'VERIFIED';
    const isWarn = det.verification_status === 'LOW_CONFIDENCE';
    const stroke = isOk ? '#10B981' : isWarn ? '#F59E0B' : '#EF4444';
    return (
      <g key={`${det.class_name}-${idx}`}>
        <rect
          x={x1 * 100}
          y={y1 * 100}
          width={Math.max(1, (x2 - x1) * 100)}
          height={Math.max(1, (y2 - y1) * 100)}
          fill="none"
          stroke={stroke}
          strokeWidth="0.45"
        />
        <text
          x={x1 * 100 + 0.5}
          y={Math.max(3, y1 * 100 - 0.8)}
          fill={stroke}
          fontSize="2.4"
          fontFamily="IBM Plex Mono, monospace"
        >
          {det.class_name} {(det.confidence * 100).toFixed(1)}%
        </text>
      </g>
    );
  };

  return (
    <div className={user ? 'space-y-6' : 'max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6'}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">
            {user ? 'Battery Assembly Scanner' : 'Public Guest Battery Scanner'}
          </h1>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl">
            {user
              ? 'Scans run through your authenticated account and save the photo, inspection record, detections, and PDF report to your private workspace.'
              : 'No login required. Images are processed in temporary storage only and automatically deleted per the retention policy. No personal history or account is created.'}
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <StatusLabel
            tone={user ? 'green' : 'cyan'}
            label={user ? `Signed In: ${user.full_name}` : 'Guest Mode (Temporary)'}
          />
        </div>
      </div>

      {/* Explicit guest-to-user claim confirmation card (NEVER auto-saves) */}
      {user && pendingGuestScan && (
        <div className="bg-cyan-950/25 border border-cyan-500/40 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-cyan-200">
                <Save className="w-4 h-4 text-cyan-400" />
                Save Temporary Guest Scan to Your Account?
              </div>
              <p className="text-xs text-slate-300 leading-relaxed max-w-2xl">
                Before signing in, you ran a guest scan ({pendingGuestScan.overall_status},{' '}
                {pendingGuestScan.detections.length} detections). It was NOT saved automatically. Confirm below only if
                you want to import this scan, image, and a new PDF report into your personal history.
              </p>
            </div>
            <div className="text-[11px] font-mono text-amber-300 flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              Expires {new Date(pendingGuestScan.temp_expires_at).toLocaleTimeString()}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[220px]">
              <label className="block text-[11px] text-slate-400 mb-1">Battery Serial (optional)</label>
              <input
                type="text"
                placeholder={pendingGuestScan.battery_serial ?? 'e.g. BATT-AERO-001'}
                value={claimSerial}
                onChange={(e) => setClaimSerial(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>
            <button
              type="button"
              disabled={claiming}
              onClick={() => void handleClaimGuestScan()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 rounded-md"
            >
              {claiming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              Save to My Account
            </button>
            <button
              type="button"
              onClick={() => void handleDiscardGuestScan()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-[#121B2D] border border-[#253554] rounded-md"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Discard
            </button>
          </div>
          {claimError && <p className="text-xs text-red-400">{claimError}</p>}
        </div>
      )}

      {claimSuccess && (
        <div className="p-3.5 rounded-md bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{claimSuccess}</span>
        </div>
      )}

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Live scanning requires the FastAPI backend with a loaded YOLO model. No simulated detection results are generated."
        />
      )}

      {backendOnline && readiness && !readiness.yolo_model_loaded && (
        <div className="p-3.5 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-amber-300 font-mono">MODEL NOT CONFIGURED</div>
            <p className="text-amber-100/80 mt-0.5">
              The backend is online, but no active YOLO or ONNX model weights are loaded. Scanning requests will return
              the real backend error until a trained model is exported and activated by an administrator.
            </p>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-12 gap-6">
        {/* Left: Capture / Upload controls */}
        <div className="lg:col-span-7 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-md border border-[#1E2B45] bg-[#0A101D] p-1">
              <button
                type="button"
                onClick={() => setMode('camera')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                  mode === 'camera' ? 'bg-cyan-500/15 text-cyan-300' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <Camera className="w-3.5 h-3.5" />
                Live Camera
              </button>
              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  setMode('upload');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                  mode === 'upload' ? 'bg-cyan-500/15 text-cyan-300' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <UploadCloud className="w-3.5 h-3.5" />
                Upload Image
              </button>
            </div>

            <div className="min-w-[200px]">
              <input
                type="text"
                placeholder="Battery Serial (optional)"
                value={batterySerial}
                onChange={(e) => setBatterySerial(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
              />
            </div>
          </div>

          {mode === 'camera' ? (
            <div className="space-y-3">
              <div className="relative aspect-video bg-[#070B14] border border-[#1E2B45] rounded-md overflow-hidden flex items-center justify-center">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className={`w-full h-full object-contain ${cameraActive ? 'block' : 'hidden'}`}
                />
                {!cameraActive && (
                  <div className="text-center space-y-2 p-6">
                    <Camera className="w-8 h-8 text-slate-500 mx-auto" />
                    <p className="text-xs text-slate-400">
                      {cameraError ?? 'Start your webcam to capture and inspect a battery assembly frame.'}
                    </p>
                  </div>
                )}
              </div>
              <canvas ref={canvasRef} className="hidden" />
              <div className="flex flex-wrap items-center gap-2.5">
                {videoDevices.length > 0 && (
                  <select
                    value={selectedDeviceId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedDeviceId(nextId);
                      if (cameraActive) void startCamera(nextId);
                    }}
                    aria-label="Select camera device"
                    className="px-2.5 py-2 text-xs bg-[#0A101D] border border-[#253554] rounded-md text-slate-200 max-w-[220px]"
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
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-100 bg-[#121B2D] hover:bg-[#19253D] border border-[#253554] rounded-md"
                  >
                    <Camera className="w-3.5 h-3.5 text-cyan-400" />
                    Start Camera
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={scanning || !backendOnline}
                      onClick={() => void handleCaptureAndScan()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
                    >
                      {scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanLine className="w-3.5 h-3.5" />}
                      Capture & Scan
                    </button>
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 bg-[#121B2D] border border-[#253554] rounded-md"
                    >
                      <Square className="w-3.5 h-3.5" />
                      Stop Camera
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <label className="block border border-dashed border-[#2C3E63] hover:border-cyan-500/50 bg-[#0A101D] rounded-md p-6 text-center cursor-pointer transition-colors">
                <UploadCloud className="w-7 h-7 text-cyan-400 mx-auto mb-2" />
                <div className="text-xs font-medium text-slate-200">
                  {selectedFile ? selectedFile.name : 'Choose a battery pack image (JPEG, PNG, or WebP)'}
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  Validated server-side with magic-byte checks before inference
                </div>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                disabled={scanning || !selectedFile || !backendOnline}
                onClick={() => void handleUploadScan()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
              >
                {scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanLine className="w-3.5 h-3.5" />}
                Run AI Scan
              </button>
            </div>
          )}

          {scanError && (
            <div className="p-3 rounded-md bg-red-950/30 border border-red-500/40 text-xs text-red-200 flex items-start gap-2">
              <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{scanError}</span>
            </div>
          )}

          {previewUrl && (
            <div className="space-y-2 pt-2 border-t border-[#1E2B45]">
              <div className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">
                Analyzed Frame & Detection Overlay
              </div>
              <div className="relative bg-[#070B14] border border-[#1E2B45] rounded-md overflow-hidden">
                <img src={previewUrl} alt="Battery scan preview" className="w-full max-h-[380px] object-contain mx-auto" />
                {result && result.detections.length > 0 && (
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    {result.detections.map((d, i) => renderOverlayBox(d, i))}
                  </svg>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right: Real Detection Results */}
        <div className="lg:col-span-5 bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100 border-b border-[#1E2B45] pb-3">
            Detection & Verification Results
          </h2>

          {!result ? (
            <div className="py-12 text-center space-y-2">
              <ScanLine className="w-7 h-7 text-slate-600 mx-auto" />
              <p className="text-xs font-mono text-slate-400">NO SCAN RESULT YET</p>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                Capture a live frame or upload a battery image to view real YOLO detections, polarity status, and assembly verification.
              </p>
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              <div className={`p-3.5 rounded-md border flex items-center justify-between ${statusTone(result.overall_status)}`}>
                <div>
                  <div className="text-[10px] font-mono uppercase opacity-80">Assembly Verdict</div>
                  <div className="text-lg font-bold font-mono">{result.overall_status}</div>
                </div>
                <div className="text-right font-mono text-[11px]">
                  <div>{result.inference_ms.toFixed(1)} ms</div>
                  <div className="opacity-80">{result.model_version}</div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                  <div className="text-[10px] text-slate-500 uppercase">Polarity Status</div>
                  <div className="font-mono text-slate-200 mt-0.5">{result.polarity_status}</div>
                </div>
                <div className="p-3 bg-[#0A101D] border border-[#1E2B45] rounded-md">
                  <div className="text-[10px] text-slate-500 uppercase">Orientation</div>
                  <div className="font-mono text-slate-200 mt-0.5">{result.orientation_summary}</div>
                </div>
              </div>

              {isUserScanResult(result) ? (
                <div className="p-3 rounded-md bg-emerald-500/10 border border-emerald-500/30 space-y-2">
                  <div className="flex items-center gap-1.5 text-emerald-300 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Saved to Your Account ({result.report_number})
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={downloadingPdf}
                      onClick={() => void handleDownloadPdf(result.report_id, result.report_number)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-emerald-400 hover:bg-emerald-300 rounded"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {downloadingPdf ? 'Preparing PDF...' : 'Download PDF Report'}
                    </button>
                    <Link
                      to="/user/inspections"
                      className="px-3 py-1.5 text-xs text-slate-200 bg-[#121B2D] border border-[#253554] rounded"
                    >
                      View My Inspections
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-md bg-cyan-500/8 border border-cyan-500/25 space-y-2">
                  <div className="flex items-center gap-1.5 text-cyan-300 font-medium">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    Temporary Guest Result (Not Saved)
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    Temporary files auto-expire at {new Date(result.temp_expires_at).toLocaleString()}. Registration is
                    optional — sign in only if you choose to save this scan and download a PDF report.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Link
                      to="/register"
                      className="px-3 py-1.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded"
                    >
                      Register to Save (Optional)
                    </Link>
                    <Link
                      to="/login"
                      className="px-3 py-1.5 text-xs text-slate-200 bg-[#121B2D] border border-[#253554] rounded"
                    >
                      Sign In
                    </Link>
                    <button
                      type="button"
                      onClick={() => void handleDiscardGuestScan(result.guest_claim_token)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs text-red-300 hover:text-red-200 bg-[#121B2D] border border-red-500/35 rounded"
                    >
                      <Trash2 className="w-3 h-3" />
                      Delete Temp Scan
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                  <span>DETECTED COMPONENTS ({result.detections.length})</span>
                  <span>ArUco: {result.aruco_markers_detected}</span>
                </div>
                {result.detections.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3">No components detected above confidence threshold.</p>
                ) : (
                  <div className="divide-y divide-[#18233A] border border-[#1E2B45] rounded-md overflow-hidden">
                    {result.detections.map((d, idx) => (
                      <div key={`${d.class_name}-${idx}`} className="p-2.5 bg-[#0A101D] flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-200 truncate">{d.class_name}</div>
                          <div className="text-[11px] font-mono text-slate-500">
                            Angle: {d.orientation_deg != null ? `${d.orientation_deg.toFixed(1)}°` : 'N/A'} · Status:{' '}
                            {d.verification_status}
                          </div>
                        </div>
                        <span className="font-mono text-cyan-300 shrink-0">{(d.confidence * 100).toFixed(1)}%</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
