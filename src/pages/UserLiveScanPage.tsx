import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Camera,
  FlipHorizontal2,
  Grid3X3,
  Loader2,
  PauseCircle,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useStation } from '../context/StationContext';
import { useToast } from '../context/ToastContext';
import type {
  GroqBatteryAnalysisResult,
  GroqComponentStatus,
  GroqVisionStatusResponse,
} from '../types/battguard';
import { ServiceStateNotice } from '../components/ServiceState';
import { ServiceStatusIndicator } from '../components/ServiceStatusIndicator';
import { ImageInspectionViewer } from '../components/ImageInspectionViewer';
import { DetectionSummaryPanel } from '../components/DetectionSummaryPanel';
import {
  buildOverlayDetectionItems,
  countLocalizedBoxes,
  deriveComponents,
  deriveOverallStatus,
  statusBadgeMeta,
  type DisplayStageStatus,
} from '../utils/detectionResults';
import {
  analyzeFrameQuality,
  captureOptimizedFrame,
  describeCameraError,
  openCameraStream,
  type FrameQualityMetrics,
} from '../utils/cameraMetrics';

type CameraPermissionState = 'prompt' | 'granted' | 'denied' | 'unavailable' | 'unknown';
type CameraConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';
type MonitoringState = 'idle' | 'starting' | 'monitoring' | 'cooldown' | 'stopping' | 'error';
type StageViewMode = 'live' | 'snapshot';

interface LiveHistoryEntry {
  id: string;
  timestamp: string;
  batterySerial: string | null;
  overallStatus: GroqComponentStatus;
  componentCount: number;
  defectCount: number;
  confidence: number | null;
  savedToAccount: boolean;
  inferenceMs: number | null;
  model: string;
  frameUrl: string;
  frameDims: { width: number; height: number };
  result: GroqBatteryAnalysisResult;
}

const INTERVAL_OPTIONS = [4, 6, 10, 15] as const;
const MAX_HISTORY_ROWS = 20;
const MAX_RECONNECT_ATTEMPTS = 2;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const ALLOWED_FRAME_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function formatDuration(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

function permissionLabel(state: CameraPermissionState): { label: string; className: string } {
  switch (state) {
    case 'granted':
      return { label: 'Granted', className: 'text-emerald-400' };
    case 'denied':
      return { label: 'Denied', className: 'text-red-400' };
    case 'prompt':
      return { label: 'Prompt Required', className: 'text-amber-300' };
    case 'unavailable':
      return { label: 'Unavailable', className: 'text-red-400' };
    default:
      return { label: 'Unknown', className: 'text-slate-400' };
  }
}

/**
 * Dedicated webcam-only Live Scan workspace with zoomable/fullscreen visual detection overlay.
 * Strictly zero file upload inputs or drag-and-drop image sections.
 * Routes captured frames through Node.js -> Groq Vision AI and saves verified records to Neon PostgreSQL.
 */
export const UserLiveScanPage: React.FC = () => {
  const {
    batterySerial,
    setBatterySerial,
    backendOnline,
    healthLoading,
    backendError,
    refetchHealth,
    setCameraStatus,
  } = useStation();
  const { pushToast } = useToast();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const qualityCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sidebarListRef = useRef<HTMLDivElement | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const monitoringRef = useRef(false);
  const startingRef = useRef(false);
  const inFlightRef = useRef(false);
  const requestGenRef = useRef(0);
  const loopTimerRef = useRef<number | null>(null);
  const qualityTimerRef = useRef<number | null>(null);
  const durationTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const prevLumaRef = useRef<Uint8Array | null>(null);
  const lastQualityRef = useRef<FrameQualityMetrics | null>(null);
  const cooldownUntilRef = useRef<number>(0);

  const batterySerialRef = useRef(batterySerial);
  const backendOnlineRef = useRef(backendOnline);
  const selectedDeviceRef = useRef('');
  const mirrorRef = useRef(false);
  const skipLowQualityRef = useRef(true);
  const historyRef = useRef<LiveHistoryEntry[]>([]);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [permissionState, setPermissionState] = useState<CameraPermissionState>('unknown');
  const [connectionState, setConnectionState] = useState<CameraConnectionState>('disconnected');
  const [monitoringState, setMonitoringState] = useState<MonitoringState>('idle');
  const [cameraResolution, setCameraResolution] = useState<{ width: number; height: number } | null>(null);
  const [showGuide, setShowGuide] = useState(true);
  const [showOverlayBoxes, setShowOverlayBoxes] = useState(true);
  const [showOverlayLabels, setShowOverlayLabels] = useState(true);
  const [viewMode, setViewMode] = useState<StageViewMode>('live');
  const [mirrorCamera, setMirrorCamera] = useState(false);
  const [intervalSec, setIntervalSec] = useState<number>(6);
  const [skipLowQuality, setSkipLowQuality] = useState(true);
  const [frameQuality, setFrameQuality] = useState<FrameQualityMetrics | null>(null);
  const [durationSec, setDurationSec] = useState(0);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [skipReason, setSkipReason] = useState<string | null>(null);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [inferenceError, setInferenceError] = useState<string | null>(null);
  const [processingFrame, setProcessingFrame] = useState(false);

  const [groqStatus, setGroqStatus] = useState<GroqVisionStatusResponse | null>(null);
  const [groqLoading, setGroqLoading] = useState(true);

  const [latestResult, setLatestResult] = useState<GroqBatteryAnalysisResult | null>(null);
  const [latestFrameUrl, setLatestFrameUrl] = useState<string | null>(null);
  const [latestFrameDims, setLatestFrameDims] = useState<{ width: number; height: number } | null>(null);
  const [selectedBoxKey, setSelectedBoxKey] = useState<string | null>(null);
  const [totalFrames, setTotalFrames] = useState(0);
  const [totalComponentsSeen, setTotalComponentsSeen] = useState(0);
  const [totalDefects, setTotalDefects] = useState(0);
  const [history, setHistory] = useState<LiveHistoryEntry[]>([]);

  useEffect(() => { batterySerialRef.current = batterySerial; }, [batterySerial]);
  useEffect(() => { backendOnlineRef.current = backendOnline; }, [backendOnline]);
  useEffect(() => { selectedDeviceRef.current = selectedDeviceId; }, [selectedDeviceId]);
  useEffect(() => { mirrorRef.current = mirrorCamera; }, [mirrorCamera]);
  useEffect(() => { skipLowQualityRef.current = skipLowQuality; }, [skipLowQuality]);
  useEffect(() => { historyRef.current = history; }, [history]);

  const loadGroqStatus = useCallback(async () => {
    setGroqLoading(true);
    try {
      const s = await api.groqAiStatus(true);
      if (mountedRef.current) setGroqStatus(s);
    } catch {
      if (mountedRef.current) setGroqStatus(null);
    } finally {
      if (mountedRef.current) setGroqLoading(false);
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const cams = list.filter((d) => d.kind === 'videoinput');
      if (!mountedRef.current) return;
      setDevices(cams);
      setSelectedDeviceId((prev) =>
        prev && cams.some((c) => c.deviceId === prev) ? prev : cams[0]?.deviceId ?? ''
      );
    } catch {
      // ignore permission-gated enumeration errors
    }
  }, []);

  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermissionState('unavailable');
      return;
    }
    let permStatus: PermissionStatus | null = null;
    const syncPerm = () => {
      if (permStatus && mountedRef.current) {
        setPermissionState(permStatus.state as CameraPermissionState);
      }
    };
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'camera' as PermissionName })
        .then((status) => {
          permStatus = status;
          syncPerm();
          status.onchange = syncPerm;
        })
        .catch(() => {
          if (mountedRef.current) setPermissionState('unknown');
        });
    }
    return () => {
      if (permStatus) permStatus.onchange = null;
    };
  }, []);

  useEffect(() => {
    void loadGroqStatus();
    void refreshDevices();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => void refreshDevices();
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [loadGroqStatus, refreshDevices]);

  const clearTimers = useCallback(() => {
    if (loopTimerRef.current !== null) {
      window.clearInterval(loopTimerRef.current);
      loopTimerRef.current = null;
    }
    if (qualityTimerRef.current !== null) {
      window.clearInterval(qualityTimerRef.current);
      qualityTimerRef.current = null;
    }
    if (durationTimerRef.current !== null) {
      window.clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
    }
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const releaseTracks = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const stopMonitoring = useCallback(() => {
    requestGenRef.current += 1;
    monitoringRef.current = false;
    clearTimers();
    releaseTracks();
    startedAtRef.current = null;
    prevLumaRef.current = null;
    lastQualityRef.current = null;
    reconnectAttemptsRef.current = 0;
    setProcessingFrame(false);
    setFrameQuality(null);
    setCameraResolution(null);
    setSkipReason(null);
    setConnectionState('disconnected');
    setMonitoringState('idle');
    setCameraStatus('disconnected');
    if (historyRef.current.length > 0) {
      setViewMode('snapshot');
    }
  }, [clearTimers, releaseTracks, setCameraStatus]);

  const captureAndAnalyze = useCallback(
    async (forceManual = false) => {
      if (inFlightRef.current) return;
      if (!forceManual && !monitoringRef.current) return;
      if (!forceManual && document.hidden) return;
      if (!forceManual && Date.now() < cooldownUntilRef.current) return;
      if (!backendOnlineRef.current) {
        setInferenceError('Backend API is unreachable. Waiting for connection to recover.');
        return;
      }

      const video = videoRef.current;
      const canvas = captureCanvasRef.current;
      if (!video || !canvas || !streamRef.current) {
        setInferenceError('Camera stream is not ready. Start monitoring to capture a frame.');
        return;
      }

      if (video.readyState < 2 || video.videoWidth < 32 || video.videoHeight < 32) {
        setSkipReason('Waiting for camera frame (>= 32×32px)');
        return;
      }

      const quality = lastQualityRef.current;
      if (!forceManual && skipLowQualityRef.current && quality && !quality.isAcceptable) {
        setSkipReason(quality.issueHint || 'Skipped low-quality frame');
        return;
      }

      const captured = await captureOptimizedFrame(video, canvas, {
        maxWidth: 1280,
        quality: 0.88,
        mirror: mirrorRef.current,
      });
      if (!captured) {
        setInferenceError('Failed to capture frame from webcam stream.');
        return;
      }

      if (captured.width < 32 || captured.height < 32) {
        setInferenceError(`Captured frame is too small (${captured.width}×${captured.height}px). Minimum is 32×32px.`);
        return;
      }
      if (captured.blob.size === 0 || !ALLOWED_FRAME_MIMES.has(captured.blob.type)) {
        setInferenceError('Captured frame was invalid or empty.');
        return;
      }
      if (captured.blob.size > MAX_FRAME_BYTES) {
        setInferenceError('Captured frame exceeded the 4 MB Groq Vision size limit.');
        return;
      }

      const gen = ++requestGenRef.current;
      inFlightRef.current = true;
      setProcessingFrame(true);
      setSkipReason(null);
      setInferenceError(null);

      try {
        const fd = new FormData();
        fd.append('file', captured.blob, `live-frame-${Date.now()}.jpg`);
        const serial = batterySerialRef.current.trim();
        if (serial) fd.append('battery_serial', serial);

        const res = await api.analyzeBatteryWithGroq(fd);
        if (!mountedRef.current || gen !== requestGenRef.current) return;

        const snapshotUrl = URL.createObjectURL(captured.blob);
        const comps = deriveComponents(res);
        const overall = deriveOverallStatus(res);

        setLatestFrameUrl(snapshotUrl);
        setLatestFrameDims({ width: captured.width, height: captured.height });
        setLatestResult(res);
        setSelectedBoxKey(null);
        setTotalFrames((n) => n + 1);
        setTotalComponentsSeen((n) => n + comps.length);
        setTotalDefects((n) => n + res.detected_defects.length);
        if (monitoringRef.current) setMonitoringState('monitoring');

        if (forceManual) {
          setViewMode('snapshot');
        }

        if (overall === 'DEFECT') {
          pushToast({
            tone: 'error',
            title: `Defect flagged (${res.detected_defects.length})`,
            description: serial ? `Pack ${serial}` : 'Inspect highlighted bounding boxes.',
          });
        }

        const entry: LiveHistoryEntry = {
          id: res.analysis_id,
          timestamp: res.analyzed_at,
          batterySerial: res.battery_serial || serial || null,
          overallStatus: overall,
          componentCount: comps.length,
          defectCount: res.detected_defects.length,
          confidence: res.confidence,
          savedToAccount: Boolean(res.saved_to_account),
          inferenceMs: typeof res.inference_ms === 'number' ? res.inference_ms : null,
          model: res.model,
          frameUrl: snapshotUrl,
          frameDims: { width: captured.width, height: captured.height },
          result: res,
        };

        setHistory((prev) => {
          const next = [entry, ...prev];
          if (next.length > MAX_HISTORY_ROWS) {
            const evicted = next.slice(MAX_HISTORY_ROWS);
            evicted.forEach((item) => {
              if (item.frameUrl.startsWith('blob:')) URL.revokeObjectURL(item.frameUrl);
            });
            return next.slice(0, MAX_HISTORY_ROWS);
          }
          return next;
        });
      } catch (err) {
        if (!mountedRef.current || gen !== requestGenRef.current) return;
        const parsed = parseApiError(err);
        if (parsed.status === 429) {
          cooldownUntilRef.current = Date.now() + 12_000;
          setCooldownSec(12);
          if (monitoringRef.current) setMonitoringState('cooldown');
          setInferenceError('Groq Vision rate limit reached. Cooling down for 12 seconds before next frame.');
        } else {
          setInferenceError(parsed.message);
        }
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) setProcessingFrame(false);
      }
    },
    [pushToast]
  );

  const connectStream = useCallback(
    async (deviceIdOverride?: string, isReconnect = false): Promise<boolean> => {
      if (startingRef.current) return false;
      startingRef.current = true;
      setCameraError(null);
      setConnectionState(isReconnect ? 'reconnecting' : 'connecting');

      if (!navigator.mediaDevices?.getUserMedia) {
        startingRef.current = false;
        setPermissionState('unavailable');
        setConnectionState('error');
        setCameraError('Camera access is unavailable in this browser.');
        setCameraStatus('error');
        return false;
      }

      try {
        releaseTracks();
        const stream = await openCameraStream(deviceIdOverride ?? (selectedDeviceRef.current || undefined));
        if (!mountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        }

        setPermissionState('granted');
        reconnectAttemptsRef.current = 0;

        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          videoTrack.onended = () => {
            if (!mountedRef.current || !monitoringRef.current) return;
            releaseTracks();
            if (reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS) {
              reconnectAttemptsRef.current += 1;
              setConnectionState('reconnecting');
              setCameraError(
                `Camera stream interrupted. Attempting to reconnect (${reconnectAttemptsRef.current}/${MAX_RECONNECT_ATTEMPTS})...`
              );
              reconnectTimerRef.current = window.setTimeout(() => {
                if (mountedRef.current && monitoringRef.current) {
                  void connectStream(selectedDeviceRef.current || undefined, true);
                }
              }, 1500);
            } else {
              stopMonitoring();
              setConnectionState('error');
              setMonitoringState('error');
              setCameraError(
                'Camera disconnected and could not reconnect. Reconnect your device and click Start Monitoring.'
              );
            }
          };
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          if (videoRef.current.videoWidth > 0 && videoRef.current.videoHeight > 0) {
            setCameraResolution({
              width: videoRef.current.videoWidth,
              height: videoRef.current.videoHeight,
            });
          }
        }

        setConnectionState('connected');
        setCameraStatus('connected');
        setViewMode('live');
        void refreshDevices();
        return true;
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setPermissionState('denied');
        }
        setConnectionState('error');
        setCameraStatus('error');
        setCameraError(describeCameraError(err));
        return false;
      } finally {
        startingRef.current = false;
      }
    },
    [refreshDevices, releaseTracks, setCameraStatus, stopMonitoring]
  );

  const startMonitoring = useCallback(async () => {
    if (monitoringRef.current || startingRef.current) return;
    setInferenceError(null);
    setCameraError(null);
    setSkipReason(null);
    setMonitoringState('starting');

    const ok = await connectStream(selectedDeviceId || undefined, false);
    if (!ok || !mountedRef.current) {
      setMonitoringState('error');
      return;
    }

    monitoringRef.current = true;
    startedAtRef.current = Date.now();
    setDurationSec(0);
    setMonitoringState('monitoring');

    durationTimerRef.current = window.setInterval(() => {
      if (startedAtRef.current !== null && mountedRef.current) {
        setDurationSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }
    }, 1000);

    qualityTimerRef.current = window.setInterval(() => {
      const video = videoRef.current;
      const sampleCanvas = qualityCanvasRef.current;
      if (!video || !sampleCanvas || !streamRef.current) return;
      const analyzed = analyzeFrameQuality(video, sampleCanvas, prevLumaRef.current);
      if (!analyzed) return;
      prevLumaRef.current = analyzed.luma;
      lastQualityRef.current = analyzed.metrics;
      if (mountedRef.current) {
        setFrameQuality(analyzed.metrics);
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          setCameraResolution((prev) =>
            prev && prev.width === video.videoWidth && prev.height === video.videoHeight
              ? prev
              : { width: video.videoWidth, height: video.videoHeight }
          );
        }
      }
    }, 300);

    window.setTimeout(() => {
      if (monitoringRef.current) void captureAndAnalyze(false);
    }, 700);
    loopTimerRef.current = window.setInterval(() => {
      void captureAndAnalyze(false);
    }, intervalSec * 1000);
  }, [captureAndAnalyze, connectStream, intervalSec, selectedDeviceId]);

  useEffect(() => {
    if (!monitoringRef.current) return;
    if (loopTimerRef.current !== null) window.clearInterval(loopTimerRef.current);
    loopTimerRef.current = window.setInterval(() => {
      void captureAndAnalyze(false);
    }, intervalSec * 1000);
  }, [captureAndAnalyze, intervalSec]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setInterval(() => {
      const rem = Math.max(0, Math.ceil((cooldownUntilRef.current - Date.now()) / 1000));
      setCooldownSec(rem);
      if (rem === 0 && monitoringRef.current) {
        setMonitoringState('monitoring');
      }
    }, 500);
    return () => window.clearInterval(t);
  }, [cooldownSec]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      monitoringRef.current = false;
      requestGenRef.current += 1;
      clearTimers();
      releaseTracks();
      historyRef.current.forEach((item) => {
        if (item.frameUrl.startsWith('blob:')) URL.revokeObjectURL(item.frameUrl);
      });
      setCameraStatus('disconnected');
    };
  }, [clearTimers, releaseTracks, setCameraStatus]);

  const components = useMemo(
    () => (latestResult ? deriveComponents(latestResult) : []),
    [latestResult]
  );

  const overlayItems = useMemo(
    () => buildOverlayDetectionItems(latestResult, components),
    [components, latestResult]
  );

  const localizedBoxCount = useMemo(() => countLocalizedBoxes(overlayItems), [overlayItems]);

  const stageStatus: DisplayStageStatus = useMemo(() => {
    if (processingFrame) return 'PROCESSING';
    if (inferenceError) return 'ERROR';
    if (latestResult) return deriveOverallStatus(latestResult);
    return 'IDLE';
  }, [inferenceError, latestResult, processingFrame]);

  const stageBadge = statusBadgeMeta(stageStatus);

  const activeMediaDims = useMemo(() => {
    if (viewMode === 'snapshot' && latestFrameDims) return latestFrameDims;
    if (cameraResolution) return cameraResolution;
    return latestFrameDims ?? { width: 0, height: 0 };
  }, [cameraResolution, latestFrameDims, viewMode]);

  const isMonitoring = monitoringState === 'monitoring' || monitoringState === 'cooldown';
  const permBadge = permissionLabel(permissionState);

  const handleSelectItem = useCallback((key: string | null) => {
    setSelectedBoxKey(key);
    if (!key) return;
    const el = sidebarListRef.current?.querySelector(`[data-det-key="${key}"]`);
    if (el && 'scrollIntoView' in el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, []);

  const showLiveVideo = viewMode === 'live' && connectionState === 'connected';
  const showFrozenSnapshot = viewMode === 'snapshot' && Boolean(latestFrameUrl);

  return (
    <div className="space-y-5">
      <canvas ref={captureCanvasRef} className="hidden" aria-hidden="true" />
      <canvas ref={qualityCanvasRef} className="hidden" aria-hidden="true" />

      {/* Top Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Live Camera Inspection</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Real-time webcam AI monitoring with zoomable bounding-box overlays and Neon persistence.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-2">
            <label htmlFor="live-battery-serial" className="text-slate-400 whitespace-nowrap">
              Pack Serial
            </label>
            <input
              id="live-battery-serial"
              type="text"
              value={batterySerial}
              onChange={(e) => setBatterySerial(e.target.value)}
              placeholder="BG-2026-0001"
              className="w-36 px-2.5 py-1.5 text-xs font-mono bg-[#0A101D] border border-[#253554] rounded-md text-cyan-300"
            />
          </div>
          <Link
            to="/user/upload-scan"
            className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-cyan-300 bg-[#0D1422] border border-[#1E2B45] rounded-md whitespace-nowrap"
          >
            Go to Upload &amp; Scan
          </Link>
        </div>
      </div>

      {/* Clean 4-Status Telemetry Header */}
      <ServiceStatusIndicator
        compact
        refreshing={healthLoading || groqLoading}
        onRefresh={() => {
          void refetchHealth();
          void loadGroqStatus();
        }}
        items={[
          {
            key: 'camera',
            label: 'CAMERA',
            value: connectionState.toUpperCase(),
            state:
              connectionState === 'connected'
                ? 'online'
                : connectionState === 'connecting' || connectionState === 'reconnecting'
                  ? 'degraded'
                  : connectionState === 'error'
                    ? 'offline'
                    : 'idle',
          },
          {
            key: 'monitoring',
            label: 'MONITORING',
            value:
              monitoringState === 'cooldown'
                ? `COOLDOWN (${cooldownSec}S)`
                : monitoringState === 'monitoring'
                  ? 'ACTIVE'
                  : monitoringState.toUpperCase(),
            state:
              monitoringState === 'monitoring'
                ? 'active'
                : monitoringState === 'cooldown' || monitoringState === 'starting'
                  ? 'degraded'
                  : monitoringState === 'error'
                    ? 'offline'
                    : 'idle',
          },
          {
            key: 'ai',
            label: 'AI ENGINE',
            value: groqLoading ? 'CHECKING' : groqStatus?.accessible ? 'READY' : 'UNAVAILABLE',
            state: groqLoading ? 'checking' : groqStatus?.accessible ? 'online' : 'degraded',
            detail: groqStatus?.selected_model || groqStatus?.detail,
          },
          {
            key: 'backend',
            label: 'BACKEND',
            value: healthLoading ? 'CHECKING' : backendOnline ? 'CONNECTED' : 'OFFLINE',
            state: healthLoading ? 'checking' : backendOnline ? 'online' : 'offline',
          },
        ]}
      />

      {!healthLoading && !backendOnline && (
        <ServiceStateNotice
          title="Backend Unavailable"
          description={backendError || 'Unable to reach the Node.js backend service.'}
          onRetry={refetchHealth}
        />
      )}

      {/* Main ~70% / ~30% Live Inspection Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Camera Workspace (~70% -> 8/12 cols) */}
        <div className="xl:col-span-8 space-y-3.5">
          {/* Camera Controls Bar */}
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedDeviceId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedDeviceId(nextId);
                    if (isMonitoring) void connectStream(nextId, false);
                  }}
                  aria-label="Select camera device"
                  className="px-2.5 py-1.5 text-xs bg-[#0A101D] border border-[#253554] rounded-md text-slate-200 max-w-[210px]"
                >
                  {devices.length === 0 ? (
                    <option value="">Default camera</option>
                  ) : (
                    devices.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Camera ${i + 1}`}
                      </option>
                    ))
                  )}
                </select>

                {!isMonitoring ? (
                  <button
                    type="button"
                    disabled={monitoringState === 'starting'}
                    onClick={() => void startMonitoring()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-60 rounded-md whitespace-nowrap"
                  >
                    {monitoringState === 'starting' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    {monitoringState === 'starting' ? 'Starting...' : 'Start Monitoring'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopMonitoring}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-red-200 bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 rounded-md whitespace-nowrap"
                  >
                    <Square className="w-3.5 h-3.5" />
                    Stop Monitoring
                  </button>
                )}

                {isMonitoring && (
                  <button
                    type="button"
                    disabled={processingFrame}
                    onClick={() => void captureAndAnalyze(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] disabled:opacity-40 rounded-md whitespace-nowrap"
                  >
                    {processingFrame ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                    ) : (
                      <Camera className="w-3.5 h-3.5 text-cyan-400" />
                    )}
                    Capture Snapshot
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums text-slate-400">
                <span>
                  Permission: <span className={permBadge.className}>{permBadge.label}</span>
                </span>
                <span aria-hidden="true">·</span>
                <span>Duration: {formatDuration(durationSec)}</span>
                <span aria-hidden="true">·</span>
                <span>Frames: {totalFrames}</span>
                <span aria-hidden="true">·</span>
                <span className={totalDefects > 0 ? 'text-red-400 font-semibold' : ''}>
                  Defects: {totalDefects}
                </span>
              </div>
            </div>

            <div className="pt-2.5 border-t border-[#182238] flex flex-wrap items-center justify-between gap-3 text-[11px] text-slate-300">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-1.5">
                  <span className="text-slate-400">Interval:</span>
                  <select
                    value={intervalSec}
                    onChange={(e) => setIntervalSec(Number(e.target.value))}
                    className="px-1.5 py-0.5 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100"
                  >
                    {INTERVAL_OPTIONS.map((sec) => (
                      <option key={sec} value={sec}>
                        {sec}s
                      </option>
                    ))}
                  </select>
                </label>

                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={skipLowQuality}
                    onChange={(e) => setSkipLowQuality(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  Skip blurry/dark frames
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowGuide((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border whitespace-nowrap ${
                    showGuide
                      ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                      : 'border-[#253554] bg-[#0A101D] text-slate-400'
                  }`}
                >
                  <Grid3X3 className="w-3 h-3" />
                  Guide
                </button>
                <button
                  type="button"
                  onClick={() => setMirrorCamera((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border whitespace-nowrap ${
                    mirrorCamera
                      ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                      : 'border-[#253554] bg-[#0A101D] text-slate-400'
                  }`}
                >
                  <FlipHorizontal2 className="w-3 h-3" />
                  Mirror
                </button>
              </div>
            </div>
          </div>

          {cameraError && (
            <div className="px-4 py-2.5 rounded-md bg-red-500/10 border border-red-500/35 text-xs text-red-300 flex items-center justify-between gap-3">
              <span>{cameraError}</span>
              <button
                type="button"
                onClick={() => void startMonitoring()}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-100 whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                Reconnect
              </button>
            </div>
          )}

          {inferenceError && (
            <div className="px-4 py-2.5 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex items-center justify-between gap-3">
              <span>{inferenceError}</span>
              {connectionState === 'connected' && (
                <button
                  type="button"
                  disabled={processingFrame}
                  onClick={() => void captureAndAnalyze(true)}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-100 disabled:opacity-50 whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3" />
                  Retry Frame
                </button>
              )}
            </div>
          )}

          {/* Large Reusable ImageInspectionViewer Stage */}
          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[#1E2B45] bg-[#0A101D] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-3">
                <div className="inline-flex rounded border border-[#253554] overflow-hidden text-[11px] font-mono">
                  <button
                    type="button"
                    onClick={() => setViewMode('live')}
                    className={`px-2.5 py-1 ${
                      viewMode === 'live'
                        ? 'bg-cyan-500/20 text-cyan-300'
                        : 'bg-[#0A101D] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Live Feed
                  </button>
                  <button
                    type="button"
                    disabled={!latestFrameUrl}
                    onClick={() => setViewMode('snapshot')}
                    className={`px-2.5 py-1 border-l border-[#253554] disabled:opacity-40 ${
                      viewMode === 'snapshot'
                        ? 'bg-cyan-500/20 text-cyan-300'
                        : 'bg-[#0A101D] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Analyzed Snapshot
                  </button>
                </div>

                {viewMode === 'live' && latestResult && connectionState === 'connected' && (
                  <span className="text-[11px] font-mono text-slate-400 hidden sm:inline">
                    Overlay synced to {new Date(latestResult.analyzed_at).toLocaleTimeString()}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2.5 text-[11px] font-mono tabular-nums">
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-semibold ${stageBadge.box}`}
                >
                  <stageBadge.Icon
                    className={`w-3 h-3 ${stageStatus === 'PROCESSING' ? 'animate-spin' : ''}`}
                  />
                  {stageBadge.label}
                </span>
                {activeMediaDims.width > 0 && activeMediaDims.height > 0 && (
                  <span className="text-slate-400">
                    {activeMediaDims.width}×{activeMediaDims.height}
                  </span>
                )}
              </div>
            </div>

            <ImageInspectionViewer
              imageUrl={showFrozenSnapshot ? latestFrameUrl : null}
              imageAlt="Captured battery frame inspection"
              liveSlot={
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className={
                    showLiveVideo
                      ? `w-full h-full object-contain ${mirrorCamera ? '-scale-x-100' : ''}`
                      : 'hidden'
                  }
                />
              }
              mediaWidth={activeMediaDims.width}
              mediaHeight={activeMediaDims.height}
              overlayItems={showLiveVideo || showFrozenSnapshot ? overlayItems : []}
              selectedKey={selectedBoxKey}
              onSelectKey={handleSelectItem}
              showBoxes={showOverlayBoxes}
              onToggleBoxes={() => setShowOverlayBoxes((v) => !v)}
              showLabels={showOverlayLabels}
              onToggleLabels={() => setShowOverlayLabels((v) => !v)}
              downloadFilename={
                latestResult
                  ? `battguard-live-${latestResult.battery_serial || latestResult.analysis_id}`
                  : 'battguard-live-snapshot'
              }
              emptySlot={
                !showLiveVideo && !showFrozenSnapshot ? (
                  <div className="text-center space-y-2.5 px-6 py-12">
                    <Camera className="w-10 h-10 text-slate-600 mx-auto" />
                    <p className="text-sm font-medium text-slate-300">
                      {connectionState === 'connecting'
                        ? 'Connecting to camera...'
                        : connectionState === 'reconnecting'
                          ? 'Reconnecting to camera...'
                          : 'Webcam Standby'}
                    </p>
                    <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                      Click Start Monitoring to stream webcam frames to Groq Vision AI and inspect detected components with interactive bounding boxes.
                    </p>
                  </div>
                ) : null
              }
              topLeftBadge={
                showFrozenSnapshot ? (
                  <div className="px-2 py-0.5 rounded bg-[#060911]/90 border border-cyan-500/40 text-[10px] font-mono text-cyan-300">
                    ANALYZED SNAPSHOT
                  </div>
                ) : showLiveVideo && showGuide ? (
                  <div className="px-2 py-0.5 rounded bg-[#060911]/85 border border-[#253554] text-[10px] font-mono text-slate-300">
                    LIVE STREAM · {totalComponentsSeen} COMPONENTS LOGGED
                  </div>
                ) : null
              }
              topRightBadge={
                skipReason && isMonitoring && !processingFrame ? (
                  <div className="px-2.5 py-1 rounded bg-[#060911]/90 border border-[#253554] text-[10px] font-mono text-slate-300 flex items-center gap-1.5">
                    <PauseCircle className="w-3 h-3 text-cyan-400 shrink-0" />
                    <span>{skipReason}</span>
                  </div>
                ) : null
              }
              bottomLeftLegend={
                showOverlayBoxes && localizedBoxCount > 0 && (showLiveVideo || showFrozenSnapshot) ? (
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

            {connectionState === 'connected' && frameQuality && (
              <div className="px-4 py-2 border-t border-[#1E2B45] bg-[#0A101D] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-400">
                <div className="flex items-center gap-2">
                  <span>
                    Lighting:{' '}
                    <span className={frameQuality.lightingLabel === 'Good' ? 'text-emerald-400' : 'text-amber-400'}>
                      {frameQuality.lightingLabel}
                    </span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Focus:{' '}
                    <span
                      className={
                        frameQuality.focusLabel === 'Sharp'
                          ? 'text-emerald-400'
                          : frameQuality.focusLabel === 'Soft'
                            ? 'text-cyan-300'
                            : 'text-red-400'
                      }
                    >
                      {frameQuality.focusLabel}
                    </span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Motion: {frameQuality.motionDelta.toFixed(1)}%</span>
                </div>
                {frameQuality.issueHint && <span className="text-amber-300 truncate">{frameQuality.issueHint}</span>}
              </div>
            )}
          </div>
        </div>

        {/* Right: AI Component Intelligence (~30% -> 4/12 cols) */}
        <div className="xl:col-span-4">
          <DetectionSummaryPanel
            result={latestResult}
            components={components}
            localizedBoxCount={localizedBoxCount}
            selectedBoxKey={selectedBoxKey}
            onSelectBoxKey={setSelectedBoxKey}
            modelLabel={groqStatus?.selected_model}
            emptyTitle="Awaiting live frame"
            emptyDescription="Start monitoring to capture webcam frames, verify components with Groq Vision AI, and inspect bounding boxes."
            listRef={sidebarListRef}
          />
        </div>
      </div>

      {/* Live Inspection History Table */}
      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[#1E2B45] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">Live Inspection History</h2>
          <span className="text-[11px] font-mono text-slate-400 tabular-nums">
            {history.length} captured frame{history.length === 1 ? '' : 's'}
          </span>
        </div>

        {history.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-500">
            No live frames inspected in this session yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#0A101D] text-slate-400 border-b border-[#1E2B45]">
                <tr>
                  <th className="text-left font-medium px-4 py-2.5">Timestamp</th>
                  <th className="text-left font-medium px-4 py-2.5">Battery ID</th>
                  <th className="text-right font-medium px-4 py-2.5">Components</th>
                  <th className="text-right font-medium px-4 py-2.5">Defects</th>
                  <th className="text-right font-medium px-4 py-2.5">Confidence</th>
                  <th className="text-right font-medium px-4 py-2.5">Latency</th>
                  <th className="text-left font-medium px-4 py-2.5">Overall Status</th>
                  <th className="text-left font-medium px-4 py-2.5">Saved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#182238] font-mono tabular-nums">
                {history.map((row) => {
                  const meta = statusBadgeMeta(row.overallStatus);
                  const isActive = latestResult?.analysis_id === row.id && viewMode === 'snapshot';
                  return (
                    <tr
                      key={row.id}
                      onClick={() => {
                        setLatestFrameUrl(row.frameUrl);
                        setLatestFrameDims(row.frameDims);
                        setLatestResult(row.result);
                        setSelectedBoxKey(null);
                        setViewMode('snapshot');
                      }}
                      className={`cursor-pointer transition-colors ${
                        isActive ? 'bg-[#131F36]' : 'hover:bg-[#111A2E]'
                      }`}
                    >
                      <td className="px-4 py-2.5 text-slate-300 whitespace-nowrap">
                        {new Date(row.timestamp).toLocaleTimeString()}
                      </td>
                      <td className="px-4 py-2.5 text-cyan-300 whitespace-nowrap">
                        {row.batterySerial || '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-200">{row.componentCount}</td>
                      <td
                        className={`px-4 py-2.5 text-right ${
                          row.defectCount > 0 ? 'text-red-400 font-semibold' : 'text-slate-400'
                        }`}
                      >
                        {row.defectCount}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-300">
                        {row.confidence !== null ? `${(row.confidence * 100).toFixed(1)}%` : 'N/A'}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-400">
                        {row.inferenceMs !== null ? `${row.inferenceMs} ms` : '—'}
                      </td>
                      <td className={`px-4 py-2.5 font-semibold whitespace-nowrap ${meta.text}`}>
                        {meta.label}
                      </td>
                      <td className="px-4 py-2.5 text-slate-400 whitespace-nowrap">
                        {row.savedToAccount ? 'Neon DB' : 'Session'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
