import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  FlipHorizontal2,
  Grid3X3,
  Loader2,
  PauseCircle,
  Play,
  ScanEye,
  Square,
} from 'lucide-react';
import { api, parseApiError } from '../services/api';
import type { DetectionResult, InspectionResponse } from '../types/battguard';
import { StatusLabel } from './ServiceState';
import {
  InspectionResultsPanel,
  LocalizedDetectionOverlay,
  UnlocalizedNoticeStrip,
  type InspectionFrameEntry,
} from './InspectionResultsPanel';
import {
  analyzeFrameQuality,
  captureOptimizedFrame,
  computeContainedMediaRect,
  describeCameraError,
  isLocalizedBox,
  openCameraStream,
  type ContainedMediaRect,
  type FrameQualityMetrics,
} from '../utils/cameraMetrics';

const INTERVAL_OPTIONS = [3, 5, 8, 12] as const;
const MAX_HISTORY_ITEMS = 8;
const MOTION_TRIGGER_THRESHOLD = 3.5;

interface LiveCameraSectionProps {
  batterySerial: string;
  stationCode: string;
  sopStepNumber: number;
  backendOnline: boolean;
  backendError: string | null;
  activeModelFallback: string | null;
  setCameraStatus: (status: 'disconnected' | 'connected' | 'error') => void;
  result: InspectionResponse | null;
  onResultChange: (res: InspectionResponse | null) => void;
  history: InspectionFrameEntry[];
  onAddHistory: (entry: InspectionFrameEntry, maxItems: number) => void;
  onMonitoringStateChange: (active: boolean) => void;
}

export const LiveCameraSection: React.FC<LiveCameraSectionProps> = ({
  batterySerial,
  stationCode,
  sopStepNumber,
  backendOnline,
  backendError,
  activeModelFallback,
  setCameraStatus,
  result,
  onResultChange,
  history,
  onAddHistory,
  onMonitoringStateChange,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const qualityCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const startingCameraRef = useRef(false);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const requestGenRef = useRef(0);
  const loopTimerRef = useRef<number | null>(null);
  const qualityTimerRef = useRef<number | null>(null);
  const prevLumaRef = useRef<Uint8Array | null>(null);
  const lastAnalyzedLumaRef = useRef<Uint8Array | null>(null);
  const lastQualityRef = useRef<FrameQualityMetrics | null>(null);
  const cooldownUntilRef = useRef<number>(0);

  const cameraActiveRef = useRef(false);
  const streamingRef = useRef(false);
  const backendOnlineRef = useRef(backendOnline);
  const batterySerialRef = useRef(batterySerial);
  const stationCodeRef = useRef(stationCode);
  const sopStepRef = useRef(sopStepNumber);
  const mirrorRef = useRef(false);
  const skipLowQualityRef = useRef(true);
  const motionOnlyRef = useRef(false);
  const sessionIdRef = useRef<string | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraConnecting, setCameraConnecting] = useState(false);
  const [cameraResolution, setCameraResolution] = useState<{ width: number; height: number } | null>(null);
  const [streamingInference, setStreamingInference] = useState(false);
  const [tabPaused, setTabPaused] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [skipReason, setSkipReason] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [inferenceError, setInferenceError] = useState<string | null>(null);

  const [frozenSnapshotUrl, setFrozenSnapshotUrl] = useState<string | null>(null);
  const [frozenDimensions, setFrozenDimensions] = useState<{ width: number; height: number } | null>(null);
  const [selectedDefectIdx, setSelectedDefectIdx] = useState<number | null>(null);
  const [intervalSec, setIntervalSec] = useState<number>(5);
  const [skipLowQuality, setSkipLowQuality] = useState(true);
  const [motionOnly, setMotionOnly] = useState(false);
  const [showGuide, setShowGuide] = useState(true);
  const [mirrorCamera, setMirrorCamera] = useState(false);
  const [fps, setFps] = useState(0);
  const [busy, setBusy] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [frameQuality, setFrameQuality] = useState<FrameQualityMetrics | null>(null);
  const [mediaRect, setMediaRect] = useState<ContainedMediaRect>({ left: 0, top: 0, width: 0, height: 0 });

  useEffect(() => { cameraActiveRef.current = cameraActive; }, [cameraActive]);
  useEffect(() => { streamingRef.current = streamingInference; }, [streamingInference]);
  useEffect(() => { backendOnlineRef.current = backendOnline; }, [backendOnline]);
  useEffect(() => { batterySerialRef.current = batterySerial; }, [batterySerial]);
  useEffect(() => { stationCodeRef.current = stationCode; }, [stationCode]);
  useEffect(() => { sopStepRef.current = sopStepNumber; }, [sopStepNumber]);
  useEffect(() => { mirrorRef.current = mirrorCamera; }, [mirrorCamera]);
  useEffect(() => { skipLowQualityRef.current = skipLowQuality; }, [skipLowQuality]);
  useEffect(() => { motionOnlyRef.current = motionOnly; }, [motionOnly]);

  useEffect(() => {
    onMonitoringStateChange(cameraActive || streamingInference);
  }, [cameraActive, onMonitoringStateChange, streamingInference]);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const cams = list.filter((d) => d.kind === 'videoinput');
      if (!mountedRef.current) return;
      setDevices(cams);
      setSelectedDeviceId((prev) => (prev && cams.some((c) => c.deviceId === prev) ? prev : cams[0]?.deviceId ?? ''));
    } catch {
      // Ignore permission-gated enumeration errors
    }
  }, []);

  const stopLoopTimer = useCallback(() => {
    if (loopTimerRef.current !== null) {
      window.clearInterval(loopTimerRef.current);
      loopTimerRef.current = null;
    }
  }, []);

  const stopQualityTimer = useCallback(() => {
    if (qualityTimerRef.current !== null) {
      window.clearInterval(qualityTimerRef.current);
      qualityTimerRef.current = null;
    }
  }, []);

  const releaseStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const stopContinuousSession = useCallback(async () => {
    stopLoopTimer();
    streamingRef.current = false;
    setStreamingInference(false);
    setSkipReason(null);
    const id = sessionIdRef.current;
    if (id) {
      sessionIdRef.current = null;
      try {
        await api.stopInspectionSession({ session_id: id });
      } catch (err) {
        if (mountedRef.current) setInferenceError(parseApiError(err).message);
      }
    }
  }, [stopLoopTimer]);

  const stopCamera = useCallback(() => {
    requestGenRef.current += 1;
    stopLoopTimer();
    stopQualityTimer();
    if (sessionIdRef.current) {
      const id = sessionIdRef.current;
      sessionIdRef.current = null;
      void api.stopInspectionSession({ session_id: id }).catch(() => {});
    }
    streamingRef.current = false;
    setStreamingInference(false);
    setSkipReason(null);
    releaseStream();
    cameraActiveRef.current = false;
    setCameraActive(false);
    setCameraConnecting(false);
    setCameraResolution(null);
    setFrameQuality(null);
    prevLumaRef.current = null;
    lastAnalyzedLumaRef.current = null;
    lastQualityRef.current = null;
    setCameraStatus('disconnected');
    setFps(0);
  }, [releaseStream, setCameraStatus, stopLoopTimer, stopQualityTimer]);

  const updateMediaRect = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    let mediaW = 0;
    let mediaH = 0;
    if (frozenSnapshotUrl && frozenDimensions) {
      mediaW = frozenDimensions.width;
      mediaH = frozenDimensions.height;
    } else if (cameraActive && cameraResolution) {
      mediaW = cameraResolution.width;
      mediaH = cameraResolution.height;
    }
    setMediaRect(computeContainedMediaRect(rect.width, rect.height, mediaW, mediaH));
  }, [cameraActive, cameraResolution, frozenDimensions, frozenSnapshotUrl]);

  useEffect(() => {
    updateMediaRect();
    const vp = viewportRef.current;
    if (!vp || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateMediaRect());
    ro.observe(vp);
    return () => ro.disconnect();
  }, [updateMediaRect]);

  const startQualitySampler = useCallback(() => {
    stopQualityTimer();
    qualityTimerRef.current = window.setInterval(() => {
      const video = videoRef.current;
      const sampleCanvas = qualityCanvasRef.current;
      if (!video || !sampleCanvas || !cameraActiveRef.current) return;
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
    }, 280);
  }, [stopQualityTimer]);

  const startCamera = useCallback(
    async (deviceIdOverride?: string) => {
      if (startingCameraRef.current) return;
      startingCameraRef.current = true;
      setCameraError(null);
      setCameraConnecting(true);

      if (!navigator.mediaDevices?.getUserMedia) {
        startingCameraRef.current = false;
        setCameraConnecting(false);
        setCameraError('Camera access is unavailable in this browser. Switch to the Uploaded Image tab instead.');
        setCameraStatus('error');
        return;
      }

      try {
        releaseStream();
        const targetId = deviceIdOverride ?? selectedDeviceId;
        const stream = await openCameraStream(targetId || undefined);

        if (!mountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          videoTrack.onended = () => {
            if (!mountedRef.current) return;
            stopCamera();
            setCameraError('Camera disconnected. Reconnect the device and click Connect Camera.');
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

        setFrozenSnapshotUrl(null);
        setFrozenDimensions(null);
        cameraActiveRef.current = true;
        setCameraActive(true);
        setCameraStatus('connected');
        startQualitySampler();
        await refreshDevices();
      } catch (err) {
        setCameraStatus('error');
        setCameraError(describeCameraError(err));
      } finally {
        startingCameraRef.current = false;
        if (mountedRef.current) setCameraConnecting(false);
      }
    },
    [refreshDevices, releaseStream, selectedDeviceId, setCameraStatus, startQualitySampler, stopCamera]
  );

  const sendFrameBlob = useCallback(
    async (
      blob: Blob,
      filename: string,
      meta: { width: number; height: number; snapshotUrl: string; fromStream: boolean }
    ) => {
      if (!backendOnlineRef.current) {
        setInferenceError(backendError || 'Backend service is currently unreachable.');
        return;
      }
      const serial = batterySerialRef.current.trim();
      if (!serial) {
        setInferenceError('Enter a battery serial number before running inspection.');
        return;
      }
      if (inFlightRef.current) return;

      const gen = ++requestGenRef.current;
      inFlightRef.current = true;
      setInferenceError(null);
      setSkipReason(null);
      setBusy(true);
      const t0 = performance.now();

      try {
        const form = new FormData();
        form.append('file', blob, filename);
        form.append('battery_serial', serial);
        form.append('station_code', stationCodeRef.current);
        form.append('sop_step_number', String(sopStepRef.current));
        const res = await api.inspectImage(form);
        if (!mountedRef.current || gen !== requestGenRef.current) {
          URL.revokeObjectURL(meta.snapshotUrl);
          return;
        }

        onResultChange(res);
        setSelectedDefectIdx(null);
        const elapsed = performance.now() - t0;
        setFps(elapsed > 0 ? Number((1000 / elapsed).toFixed(2)) : 0);

        onAddHistory(
          {
            id: res.id,
            timestamp: res.created_at,
            previewUrl: meta.snapshotUrl,
            width: meta.width,
            height: meta.height,
            result: res,
          },
          MAX_HISTORY_ITEMS
        );

        if (!meta.fromStream && cameraActiveRef.current) {
          setFrozenSnapshotUrl(meta.snapshotUrl);
          setFrozenDimensions({ width: meta.width, height: meta.height });
        }
      } catch (err) {
        URL.revokeObjectURL(meta.snapshotUrl);
        if (!mountedRef.current || gen !== requestGenRef.current) return;
        const parsed = parseApiError(err);
        if (parsed.status === 429) {
          cooldownUntilRef.current = Date.now() + 12_000;
          setCooldownSec(12);
          setInferenceError('AI rate limit reached. Live stream paused for 12 seconds before retrying.');
        } else {
          setInferenceError(parsed.message);
        }
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [backendError, onAddHistory, onResultChange]
  );

  const captureAndInspect = useCallback(
    async (fromStream = false) => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || !cameraActiveRef.current) {
        if (!fromStream) setCameraError('Connect the camera before capturing a frame.');
        return;
      }

      if (fromStream) {
        if (document.hidden) return;
        if (Date.now() < cooldownUntilRef.current) return;
        if (inFlightRef.current) return;

        const q = lastQualityRef.current;
        if (skipLowQualityRef.current && q && !q.isAcceptable) {
          setSkippedCount((c) => c + 1);
          setSkipReason(q.issueHint || 'Skipped low-quality frame');
          return;
        }

        if (motionOnlyRef.current && prevLumaRef.current && lastAnalyzedLumaRef.current) {
          const cur = prevLumaRef.current;
          const prev = lastAnalyzedLumaRef.current;
          let diff = 0;
          for (let i = 0; i < cur.length; i++) diff += Math.abs(cur[i] - prev[i]);
          const pct = (diff / cur.length / 255) * 100;
          if (pct < MOTION_TRIGGER_THRESHOLD) {
            setSkippedCount((c) => c + 1);
            setSkipReason(`Scene unchanged (${pct.toFixed(1)}% delta)`);
            return;
          }
        }
      }

      const captured = await captureOptimizedFrame(video, canvas, {
        maxWidth: 1280,
        quality: 0.88,
        mirror: mirrorRef.current,
      });
      if (!captured) {
        if (!fromStream) setCameraError('Camera frame is not ready yet. Wait a moment and try again.');
        return;
      }

      if (prevLumaRef.current) {
        lastAnalyzedLumaRef.current = prevLumaRef.current.slice();
      }
      const snapshotUrl = URL.createObjectURL(captured.blob);
      await sendFrameBlob(captured.blob, `${batterySerialRef.current.trim() || 'frame'}_${Date.now()}.jpg`, {
        width: captured.width,
        height: captured.height,
        snapshotUrl,
        fromStream,
      });
    },
    [sendFrameBlob]
  );

  const toggleContinuous = useCallback(async () => {
    if (streamingRef.current) {
      await stopContinuousSession();
      return;
    }
    if (!cameraActiveRef.current || !backendOnlineRef.current) {
      setInferenceError('Connect the camera while the backend is online to start monitoring.');
      return;
    }
    if (!batterySerialRef.current.trim()) {
      setInferenceError('Enter a battery serial number before starting monitoring.');
      return;
    }
    try {
      setInferenceError(null);
      setSkipReason(null);
      setSkippedCount(0);
      setFrozenSnapshotUrl(null);
      setFrozenDimensions(null);
      const started = await api.startInspectionSession({
        battery_serial: batterySerialRef.current.trim(),
        station_code: stationCodeRef.current,
      });
      sessionIdRef.current = started.session_id;
      streamingRef.current = true;
      setStreamingInference(true);
      void captureAndInspect(true);
      stopLoopTimer();
      loopTimerRef.current = window.setInterval(() => {
        void captureAndInspect(true);
      }, intervalSec * 1000);
    } catch (err) {
      setInferenceError(parseApiError(err).message);
    }
  }, [captureAndInspect, intervalSec, stopContinuousSession, stopLoopTimer]);

  useEffect(() => {
    if (!streamingInference) return;
    stopLoopTimer();
    loopTimerRef.current = window.setInterval(() => {
      void captureAndInspect(true);
    }, intervalSec * 1000);
    return stopLoopTimer;
  }, [captureAndInspect, intervalSec, stopLoopTimer, streamingInference]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setInterval(() => {
      setCooldownSec(Math.max(0, Math.ceil((cooldownUntilRef.current - Date.now()) / 1000)));
    }, 500);
    return () => window.clearInterval(t);
  }, [cooldownSec]);

  useEffect(() => {
    const onVisibility = () => setTabPaused(document.hidden && streamingRef.current);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    void refreshDevices();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => void refreshDevices();
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [refreshDevices]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      if (cameraActiveRef.current && !inFlightRef.current) {
        e.preventDefault();
        void captureAndInspect(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [captureAndInspect]);

  // Guaranteed webcam release on unmount (including switching to Uploaded Image tab)
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestGenRef.current += 1;
      stopLoopTimer();
      stopQualityTimer();
      if (sessionIdRef.current) {
        void api.stopInspectionSession({ session_id: sessionIdRef.current }).catch(() => {});
        sessionIdRef.current = null;
      }
      releaseStream();
      setCameraStatus('disconnected');
      onMonitoringStateChange(false);
    };
  }, [onMonitoringStateChange, releaseStream, setCameraStatus, stopLoopTimer, stopQualityTimer]);

  const { localizedDetections, unlocalizedDetections } = useMemo(() => {
    const localized: Array<{ det: DetectionResult; idx: number }> = [];
    const unlocalized: Array<{ det: DetectionResult; idx: number }> = [];
    (result?.detections ?? []).forEach((det, idx) => {
      if (isLocalizedBox(det.bbox_xyxy, det.is_localized)) localized.push({ det, idx });
      else unlocalized.push({ det, idx });
    });
    return { localizedDetections: localized, unlocalizedDetections: unlocalized };
  }, [result]);

  const showingFrozen = Boolean(frozenSnapshotUrl);

  return (
    <div className="space-y-4">
      {/* Live Camera Controls Toolbar */}
      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedDeviceId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedDeviceId(nextId);
                if (cameraActive) void startCamera(nextId);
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

            {!cameraActive ? (
              <button
                type="button"
                disabled={cameraConnecting}
                onClick={() => void startCamera()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-60 rounded-md whitespace-nowrap shrink-0 transition-colors"
              >
                {cameraConnecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
                {cameraConnecting ? 'Connecting...' : 'Connect Camera'}
              </button>
            ) : (
              <button
                type="button"
                onClick={stopCamera}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/12 border border-red-500/35 rounded-md hover:bg-red-500/20 whitespace-nowrap shrink-0 transition-colors"
              >
                <CameraOff className="w-3.5 h-3.5" />
                Stop Camera
              </button>
            )}

            <button
              type="button"
              onClick={() => void toggleContinuous()}
              disabled={!cameraActive}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors ${
                streamingInference
                  ? 'text-amber-200 bg-amber-500/15 border-amber-500/40 hover:bg-amber-500/20'
                  : 'text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border-[#253554]'
              }`}
            >
              {streamingInference ? (
                <Square className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Play className="w-3.5 h-3.5 text-emerald-400" />
              )}
              {streamingInference ? 'Stop Monitoring' : 'Start Monitoring'}
            </button>

            <button
              type="button"
              onClick={() => void captureAndInspect(false)}
              disabled={!cameraActive || busy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded-md disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" /> : <ScanEye className="w-3.5 h-3.5" />}
              Capture Frame
            </button>
          </div>

          {cameraActive && (
            <div className="text-[11px] text-slate-400 whitespace-nowrap">
              Press <kbd className="px-1.5 py-0.5 rounded bg-[#121B2D] border border-[#253554] font-mono text-slate-200">Space</kbd> to capture
            </div>
          )}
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

            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={motionOnly}
                onChange={(e) => setMotionOnly(e.target.checked)}
                className="accent-cyan-400"
              />
              Only inspect on movement
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border whitespace-nowrap transition-colors ${
                showGuide
                  ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                  : 'border-[#253554] bg-[#0A101D] text-slate-400 hover:text-slate-200'
              }`}
              title="Toggle framing guide"
            >
              <Grid3X3 className="w-3 h-3" />
              Guide
            </button>
            <button
              type="button"
              onClick={() => setMirrorCamera((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border whitespace-nowrap transition-colors ${
                mirrorCamera
                  ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                  : 'border-[#253554] bg-[#0A101D] text-slate-400 hover:text-slate-200'
              }`}
              title="Mirror webcam feed horizontally"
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
            onClick={() => void startCamera()}
            className="shrink-0 px-2.5 py-1 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-100 whitespace-nowrap"
          >
            Retry Camera
          </button>
        </div>
      )}
      {inferenceError && (
        <div className="px-4 py-2.5 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
          {inferenceError}
          {cooldownSec > 0 && <span className="ml-2 font-mono tabular-nums text-amber-300">({cooldownSec}s cooldown)</span>}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 items-start">
        {/* Live Camera Viewport */}
        <div className="xl:col-span-2 bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#1E2B45] bg-[#0A101D] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-3">
              <StatusLabel
                tone={
                  showingFrozen
                    ? 'amber'
                    : streamingInference
                      ? tabPaused
                        ? 'amber'
                        : 'green'
                      : cameraActive
                        ? 'green'
                        : 'slate'
                }
                label={
                  showingFrozen
                    ? 'Snapshot Review'
                    : streamingInference
                      ? tabPaused
                        ? 'Paused (Tab Hidden)'
                        : busy
                          ? 'Analyzing Frame'
                          : 'Auto-Monitoring'
                      : cameraActive
                        ? 'Camera Live'
                        : 'Camera Idle'
                }
              />
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />}
              {showingFrozen && (
                <button
                  type="button"
                  onClick={() => {
                    setFrozenSnapshotUrl(null);
                    setFrozenDimensions(null);
                    setSelectedDefectIdx(null);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/25 whitespace-nowrap"
                >
                  <Play className="w-3 h-3" />
                  {cameraActive ? 'Resume Live' : 'Close Snapshot'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-400">
              {cameraResolution && cameraActive && !showingFrozen && (
                <span>
                  {cameraResolution.width}×{cameraResolution.height}
                </span>
              )}
              {result && (
                <>
                  {cameraResolution && cameraActive && !showingFrozen && <span aria-hidden="true">·</span>}
                  <span>{new Date(result.created_at).toLocaleTimeString()}</span>
                </>
              )}
            </div>
          </div>

          <div
            ref={viewportRef}
            className="relative aspect-video bg-[#060911] flex items-center justify-center overflow-hidden"
          >
            <video
              ref={videoRef}
              playsInline
              muted
              className={
                cameraActive && !showingFrozen
                  ? `w-full h-full object-contain ${mirrorCamera ? '-scale-x-100' : ''}`
                  : 'hidden'
              }
            />

            {showingFrozen && frozenSnapshotUrl && (
              <img
                src={frozenSnapshotUrl}
                alt="Captured camera snapshot"
                className="w-full h-full object-contain"
              />
            )}

            {!cameraActive && !showingFrozen && (
              <div className="text-center space-y-2.5 px-6">
                <Camera className="w-8 h-8 text-slate-600 mx-auto" />
                <p className="text-xs text-slate-400">Click Connect Camera to start live station detection.</p>
              </div>
            )}

            {cameraActive && !showingFrozen && showGuide && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-8">
                <div className="relative w-full max-w-[78%] h-full max-h-[78%] border border-cyan-400/25 rounded-sm">
                  <span className="absolute -top-px -left-px w-5 h-5 border-t-2 border-l-2 border-cyan-400/80" />
                  <span className="absolute -top-px -right-px w-5 h-5 border-t-2 border-r-2 border-cyan-400/80" />
                  <span className="absolute -bottom-px -left-px w-5 h-5 border-b-2 border-l-2 border-cyan-400/80" />
                  <span className="absolute -bottom-px -right-px w-5 h-5 border-b-2 border-r-2 border-cyan-400/80" />
                  <span className="absolute top-2 left-1/2 -translate-x-1/2 text-[10px] font-mono text-cyan-300/85 bg-[#060911]/75 px-2 py-0.5 rounded whitespace-nowrap">
                    Center battery assembly within frame
                  </span>
                </div>
              </div>
            )}

            {result && (
              <>
                <LocalizedDetectionOverlay
                  detections={localizedDetections}
                  mediaRect={mediaRect}
                  selectedDefectIdx={selectedDefectIdx}
                />
                <UnlocalizedNoticeStrip detections={unlocalizedDetections} />
              </>
            )}

            {skipReason && streamingInference && !busy && (
              <div className="pointer-events-none absolute top-2 right-2 px-2.5 py-1 rounded bg-[#060911]/85 border border-[#253554] text-[10px] font-mono text-slate-300 flex items-center gap-1.5">
                <PauseCircle className="w-3 h-3 text-cyan-400 shrink-0" />
                <span>{skipReason}</span>
              </div>
            )}
          </div>

          {cameraActive && frameQuality && (
            <div className="px-4 py-2 border-t border-[#1E2B45] bg-[#0A101D] flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-slate-400">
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
                <span>
                  Motion: <span className="text-slate-200">{frameQuality.motionDelta.toFixed(1)}%</span>
                </span>
                {skippedCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Skipped: <span className="text-cyan-300">{skippedCount}</span>
                    </span>
                  </>
                )}
              </div>
              {frameQuality.issueHint && <span className="text-amber-300 truncate">{frameQuality.issueHint}</span>}
            </div>
          )}

          {history.length > 0 && (
            <div className="px-3.5 py-2.5 border-t border-[#1E2B45] bg-[#080D18]">
              <div className="text-[11px] font-medium text-slate-400 mb-2">
                Recent Camera Frames ({history.length})
              </div>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {history.map((item) => {
                  const active = result?.id === item.id;
                  const statusTone =
                    item.result.overall_status === 'PASS'
                      ? 'text-emerald-400'
                      : item.result.overall_status === 'HOLD'
                        ? 'text-amber-400'
                        : 'text-red-400';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onResultChange(item.result);
                        setSelectedDefectIdx(null);
                        setFrozenSnapshotUrl(item.previewUrl);
                        setFrozenDimensions({ width: item.width, height: item.height });
                      }}
                      className={`shrink-0 w-24 rounded overflow-hidden border bg-[#0A101D] text-left transition-colors ${
                        active ? 'border-cyan-400' : 'border-[#1E2B45] hover:border-[#334974]'
                      }`}
                    >
                      <img src={item.previewUrl} alt="Captured camera frame" className="w-full h-12 object-cover" />
                      <div className="px-1.5 py-1 text-[10px] font-mono tabular-nums border-t border-[#1A253D] flex items-center justify-between">
                        <span className={statusTone}>{item.result.overall_status}</span>
                        <span className="text-slate-400">{item.result.detections.length}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Live Camera Results Panel */}
        <InspectionResultsPanel
          title="Camera Results"
          emptyHint="Connect your station camera and capture a frame or start monitoring to inspect live defects."
          emptyBullets={[
            'Lighting, focus, and motion checks run locally before calling AI.',
            'Localized defects draw aligned boxes on the video or snapshot.',
            'Switching to Uploaded Image automatically stops your camera feed.',
          ]}
          result={result}
          selectedDefectIdx={selectedDefectIdx}
          onSelectDefect={setSelectedDefectIdx}
          showDetails={showDetails}
          onToggleDetails={() => setShowDetails((v) => !v)}
          localizedCount={localizedDetections.length}
          activeModelFallback={activeModelFallback}
          sopStepNumber={sopStepNumber}
          fps={fps}
          sharpness={frameQuality?.sharpness ?? null}
          brightness={frameQuality?.brightness ?? null}
          downloadUrl={frozenSnapshotUrl}
          downloadName={`${batterySerial || 'camera-capture'}.jpg`}
        />
      </div>

      <canvas ref={canvasRef} className="hidden" />
      <canvas ref={qualityCanvasRef} className="hidden" />
    </div>
  );
};
