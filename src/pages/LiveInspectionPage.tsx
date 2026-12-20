import React, { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, Download, ImagePlus, Play, ScanEye, Square } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useStation } from '../context/StationContext';
import type { InspectionResponse } from '../types/battguard';
import { ServiceStateNotice, StatusLabel } from '../components/ServiceState';

export const LiveInspectionPage: React.FC = () => {
  const { batterySerial, setBatterySerial, stationCode, backendOnline, readiness, setCameraStatus } = useStation();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const loopTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const previewUrlRef = useRef<string | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [cameraActive, setCameraActive] = useState(false);
  const [streamingInference, setStreamingInference] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [inferenceError, setInferenceError] = useState<string | null>(null);
  const [staticPreviewUrl, setStaticPreviewUrl] = useState<string | null>(null);
  const [result, setResult] = useState<InspectionResponse | null>(null);
  const [sopStepNumber, setSopStepNumber] = useState<number>(3);
  const [fps, setFps] = useState<number>(0);
  const [busy, setBusy] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);

  const refreshDevices = async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const cams = list.filter((d) => d.kind === 'videoinput');
      setDevices(cams);
      if (cams.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(cams[0].deviceId);
      }
    } catch {
      // Ignore permission-gated enumeration errors until getUserMedia is invoked
    }
  };

  useEffect(() => {
    previewUrlRef.current = staticPreviewUrl;
  }, [staticPreviewUrl]);

  useEffect(() => {
    void refreshDevices();
    return () => {
      if (loopTimerRef.current !== null) window.clearInterval(loopTimerRef.current);
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop());
      if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      setCameraStatus('disconnected');
    };
  }, [setCameraStatus]);

  const startCamera = async () => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Browser MediaDevices API unavailable in this environment.');
      setCameraStatus('error');
      return;
    }
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : { facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (staticPreviewUrl && staticPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(staticPreviewUrl);
      }
      setStaticPreviewUrl(null);
      setCameraActive(true);
      setCameraStatus('connected');
      await refreshDevices();
    } catch (err) {
      setCameraStatus('error');
      setCameraError(`Camera connection failed: ${err instanceof Error ? err.message : 'Permission denied'}`);
    }
  };

  const stopCamera = () => {
    if (loopTimerRef.current !== null) {
      window.clearInterval(loopTimerRef.current);
      loopTimerRef.current = null;
    }
    if (sessionId) {
      const id = sessionId;
      setSessionId(null);
      void api.stopInspectionSession({ session_id: id }).catch(() => {
        // Ignore network errors during teardown
      });
    }
    setStreamingInference(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setCameraStatus('disconnected');
    setFps(0);
  };

  const sendFrameBlob = async (blob: Blob, filename: string) => {
    if (!backendOnline) {
      setInferenceError('Backend API is offline. Real YOLO/ONNX inference cannot run without the FastAPI server.');
      return;
    }
    if (!batterySerial.trim()) {
      setInferenceError('Enter a Battery Serial Number in the top bar before running inspection.');
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setInferenceError(null);
    setBusy(true);
    const t0 = performance.now();
    try {
      const form = new FormData();
      form.append('file', blob, filename);
      form.append('battery_serial', batterySerial.trim());
      form.append('station_code', stationCode);
      form.append('sop_step_number', String(sopStepNumber));
      const res = await api.inspectImage(form);
      setResult(res);
      const elapsed = performance.now() - t0;
      setFps(elapsed > 0 ? Number((1000 / elapsed).toFixed(1)) : 0);
    } catch (err) {
      setInferenceError(parseApiError(err).message);
      setResult(null);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  const captureAndInspect = async () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !cameraActive) {
      setCameraError('Start the camera first or upload an image file.');
      return;
    }
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (blob) await sendFrameBlob(blob, `${batterySerial || 'frame'}_${Date.now()}.jpg`);
  };

  const toggleContinuous = async () => {
    if (streamingInference) {
      if (loopTimerRef.current !== null) window.clearInterval(loopTimerRef.current);
      loopTimerRef.current = null;
      setStreamingInference(false);
      if (sessionId) {
        const id = sessionId;
        setSessionId(null);
        try {
          await api.stopInspectionSession({ session_id: id });
        } catch (err) {
          setInferenceError(parseApiError(err).message);
        }
      }
      return;
    }
    if (!cameraActive || !backendOnline) {
      setInferenceError('Continuous inspection requires both an active webcam stream and a connected FastAPI backend.');
      return;
    }
    if (!batterySerial.trim()) {
      setInferenceError('Enter a Battery Serial Number in the top bar before starting inspection.');
      return;
    }
    try {
      setInferenceError(null);
      const started = await api.startInspectionSession({
        battery_serial: batterySerial.trim(),
        station_code: stationCode,
      });
      setSessionId(started.session_id);
      setStreamingInference(true);
      loopTimerRef.current = window.setInterval(() => {
        void captureAndInspect();
      }, 1000);
    } catch (err) {
      setInferenceError(parseApiError(err).message);
    }
  };

  const handleUploadImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    stopCamera();
    if (staticPreviewUrl && staticPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(staticPreviewUrl);
    }
    const url = URL.createObjectURL(file);
    setStaticPreviewUrl(url);
    await sendFrameBlob(file, file.name);
    e.target.value = '';
  };

  const boxColor = (status: string) =>
    status === 'VERIFIED'
      ? '#10B981'
      : status === 'LOW_CONFIDENCE'
        ? '#F59E0B'
        : '#EF4444';

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-semibold text-slate-100">Live Camera Inspection</h2>
        <p className="text-xs text-slate-400 mt-1">
          Streams real camera frames or uploaded images directly to FastAPI YOLO / ONNX + ArUco orientation backend. No fabricated detections are rendered.
        </p>
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Webcam preview works locally in the browser, but bounding boxes, ArUco homography, orientation angles, and verification status require the FastAPI + Ultralytics/ONNX backend."
        />
      )}

      {/* Controls */}
      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedDeviceId}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            aria-label="Select camera device"
            className="px-2.5 py-1.5 text-xs bg-[#0A101D] border border-[#253554] rounded-md text-slate-200 max-w-[200px]"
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
              onClick={() => void startCamera()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md"
            >
              <Camera className="w-3.5 h-3.5" />
              Connect Camera
            </button>
          ) : (
            <button
              type="button"
              onClick={stopCamera}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/12 border border-red-500/35 rounded-md"
            >
              <CameraOff className="w-3.5 h-3.5" />
              Stop Camera
            </button>
          )}

          <button
            type="button"
            onClick={() => void toggleContinuous()}
            disabled={!cameraActive}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded-md disabled:opacity-40"
          >
            {streamingInference ? <Square className="w-3.5 h-3.5 text-amber-400" /> : <Play className="w-3.5 h-3.5 text-emerald-400" />}
            {streamingInference ? 'Stop Stream' : 'Start Inspection'}
          </button>

          <button
            type="button"
            onClick={() => void captureAndInspect()}
            disabled={!cameraActive || busy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded-md disabled:opacity-40"
          >
            <ScanEye className="w-3.5 h-3.5" />
            Capture & Infer
          </button>

          <button
            type="button"
            onClick={() => uploadRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#121B2D] hover:bg-[#18233A] border border-[#253554] rounded-md"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            Inspect Image
          </button>
          <input ref={uploadRef} type="file" accept="image/jpeg,image/png,image/webp,image/jpg" className="hidden" onChange={(e) => void handleUploadImage(e)} />
        </div>

        <div className="flex items-center gap-2 text-xs">
          <label className="text-slate-400">Serial:</label>
          <input
            type="text"
            value={batterySerial}
            onChange={(e) => setBatterySerial(e.target.value)}
            placeholder="BG-2026-0001"
            className="w-32 px-2 py-1 font-mono bg-[#0A101D] border border-[#253554] rounded text-cyan-300"
          />
          <label className="text-slate-400">Step:</label>
          <select
            value={sopStepNumber}
            onChange={(e) => setSopStepNumber(Number(e.target.value))}
            className="px-2 py-1 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100"
          >
            {[1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
      </div>

      {cameraError && (
        <div className="px-4 py-2.5 rounded-md bg-red-500/10 border border-red-500/35 text-xs text-red-300">
          {cameraError}
        </div>
      )}
      {inferenceError && (
        <div className="px-4 py-2.5 rounded-md bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
          {inferenceError}
        </div>
      )}

      {/* Viewport + real backend detection readout */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[#1E2B45] bg-[#0A101D] flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-4">
              <StatusLabel
                tone={cameraActive ? 'green' : 'slate'}
                label={cameraActive ? 'Webcam Live' : staticPreviewUrl ? 'Static Image' : 'No Feed'}
              />
              <span className="font-mono tabular-nums text-slate-300">FPS: {fps.toFixed(1)}</span>
              <span className="font-mono tabular-nums text-slate-300">
                Inference: {result ? `${result.inference_ms.toFixed(1)} ms` : '—'}
              </span>
              <span className="font-mono tabular-nums text-slate-300">
                ArUco: {result ? `${result.aruco_markers_detected} markers` : '—'}
              </span>
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              {readiness?.active_model_version ?? 'No model loaded'}
            </span>
          </div>

          <div className="relative aspect-video bg-[#060911] flex items-center justify-center overflow-hidden">
            <video
              ref={videoRef}
              playsInline
              muted
              className={cameraActive ? 'w-full h-full object-contain' : 'hidden'}
            />
            {!cameraActive && (
              staticPreviewUrl ? (
                <img src={staticPreviewUrl} alt="Uploaded battery assembly frame" className="w-full h-full object-contain" />
              ) : (
                <div className="text-center space-y-2 px-6">
                  <Camera className="w-8 h-8 text-slate-600 mx-auto" />
                  <p className="text-xs text-slate-400">
                    Connect a USB/integrated inspection camera or upload a battery image to run backend inference.
                  </p>
                </div>
              )
            )}

            {/* Render ONLY real detections returned from FastAPI backend */}
            {result && result.detections.length > 0 && (
              <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none">
                {result.detections.map((d, i) => {
                  const [x1, y1, x2, y2] = d.bbox_xyxy;
                  const stroke = boxColor(d.verification_status);
                  return (
                    <g key={d.id ?? i}>
                      <rect
                        x={x1 * 1000}
                        y={y1 * 1000}
                        width={(x2 - x1) * 1000}
                        height={(y2 - y1) * 1000}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={3}
                      />
                      <text
                        x={x1 * 1000 + 4}
                        y={Math.max(18, y1 * 1000 - 6)}
                        fill={stroke}
                        fontSize={18}
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {d.class_name} {(d.confidence * 100).toFixed(1)}%
                      </text>
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
        </div>

        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg flex flex-col">
          <div className="px-4 py-3 border-b border-[#1E2B45] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">Detection Output</h3>
            {result && (
              <StatusLabel
                tone={result.overall_status === 'PASS' ? 'green' : result.overall_status === 'HOLD' ? 'amber' : 'red'}
                label={result.overall_status}
              />
            )}
          </div>
          <div className="flex-1 p-4 space-y-2.5 overflow-y-auto max-h-[420px]">
            {!result ? (
              <p className="text-xs text-slate-500">
                No backend inference results yet. Once connected and executed, component detections, orientation angles, and verification states will appear here.
              </p>
            ) : result.detections.length === 0 ? (
              <p className="text-xs text-slate-400">Model returned 0 detections above confidence threshold.</p>
            ) : (
              result.detections.map((d, i) => (
                <div key={d.id ?? i} className="p-3 rounded bg-[#0A101D] border border-[#1A253D] text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="font-medium text-slate-100">{d.class_name}</span>
                    <span className="font-mono tabular-nums text-cyan-300">{(d.confidence * 100).toFixed(1)}%</span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-400">
                    Angle: {d.orientation_deg != null ? `${d.orientation_deg.toFixed(1)}°` : 'N/A'} / Exp:{' '}
                    {d.expected_angle_deg != null ? `${d.expected_angle_deg.toFixed(1)}°` : 'N/A'}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Status: <span className="font-mono text-slate-200">{d.verification_status}</span>
                  </div>
                </div>
              ))
            )}
          </div>
          {staticPreviewUrl && (
            <div className="p-3 border-t border-[#1E2B45]">
              <a
                href={staticPreviewUrl}
                download={`${batterySerial || 'capture'}.jpg`}
                className="inline-flex items-center gap-1.5 text-xs text-cyan-400 hover:text-cyan-300"
              >
                <Download className="w-3.5 h-3.5" />
                Download Captured Frame
              </a>
            </div>
          )}
        </div>
      </div>

      <canvas ref={canvasRef} className="hidden" />
    </div>
  );
};
