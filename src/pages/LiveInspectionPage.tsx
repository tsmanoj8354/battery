import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useStation } from '../context/StationContext';
import type { InspectionResponse } from '../types/battguard';
import { ServiceStateNotice } from '../components/ServiceState';
import { LiveCameraSection } from '../components/LiveCameraSection';
import type { InspectionFrameEntry } from '../components/InspectionResultsPanel';

/**
 * Admin station Live Scan page — strictly webcam-only monitoring.
 * Zero manual image upload section.
 */
export const LiveInspectionPage: React.FC = () => {
  const {
    batterySerial,
    setBatterySerial,
    stationCode,
    backendOnline,
    healthLoading,
    backendError,
    readiness,
    refetchHealth,
    setCameraStatus,
  } = useStation();

  const [sopStepNumber, setSopStepNumber] = useState<number>(3);
  const [cameraResult, setCameraResult] = useState<InspectionResponse | null>(null);
  const [cameraHistory, setCameraHistory] = useState<InspectionFrameEntry[]>([]);
  const cameraHistoryRef = useRef<InspectionFrameEntry[]>([]);

  useEffect(() => {
    cameraHistoryRef.current = cameraHistory;
  }, [cameraHistory]);

  useEffect(() => {
    return () => {
      for (const item of cameraHistoryRef.current) {
        if (item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  const addCameraHistory = useCallback((entry: InspectionFrameEntry, maxItems: number) => {
    setCameraHistory((prev) => {
      const next = [entry, ...prev];
      if (next.length > maxItems) {
        const evicted = next.slice(maxItems);
        for (const item of evicted) {
          if (item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
        }
        return next.slice(0, maxItems);
      }
      return next;
    });
  }, []);

  const noop = useCallback(() => {}, []);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">Live Scan</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Station webcam monitoring powered by Node.js and Groq Vision AI.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="inline-flex items-center gap-1.5 text-slate-400 whitespace-nowrap">
            <span>Serial</span>
            <input
              type="text"
              value={batterySerial}
              onChange={(e) => setBatterySerial(e.target.value)}
              placeholder="BG-2026-0001"
              className="w-32 px-2 py-1 font-mono bg-[#0A101D] border border-[#253554] rounded text-cyan-300"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 text-slate-400 whitespace-nowrap">
            <span>Step</span>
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
          </label>
          <span className="hidden sm:inline text-[11px] font-mono text-slate-500 whitespace-nowrap">
            {stationCode}
          </span>
        </div>
      </div>

      {!healthLoading && !backendOnline && (
        <ServiceStateNotice
          title="Backend Unavailable"
          description={backendError || 'Unable to reach the Node.js backend service.'}
          onRetry={refetchHealth}
        />
      )}

      <LiveCameraSection
        batterySerial={batterySerial}
        stationCode={stationCode}
        sopStepNumber={sopStepNumber}
        backendOnline={backendOnline}
        backendError={backendError}
        activeModelFallback={readiness?.active_model_version ?? null}
        setCameraStatus={setCameraStatus}
        result={cameraResult}
        onResultChange={setCameraResult}
        history={cameraHistory}
        onAddHistory={addCameraHistory}
        onMonitoringStateChange={noop}
      />
    </div>
  );
};
