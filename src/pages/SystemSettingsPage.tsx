import React from 'react';
import { RefreshCw } from 'lucide-react';
import { useStation } from '../context/StationContext';
import { StatusLabel } from '../components/ServiceState';

export const SystemSettingsPage: React.FC = () => {
  const { backendOnline, readiness, refetchHealth, stationCode, setStationCode } = useStation();

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xl font-semibold text-slate-100">Settings</h2>
        <p className="text-xs text-slate-400 mt-0.5">Configure station preferences and view service status.</p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4 text-xs">
          <h3 className="text-sm font-semibold text-slate-100">Station Preferences</h3>
          <div>
            <label className="block text-slate-400 mb-1">Default Station Code</label>
            <input
              type="text"
              value={stationCode}
              onChange={(e) => setStationCode(e.target.value)}
              className="w-48 px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100"
            />
          </div>
        </div>

        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">Service Readiness</h3>
            <button
              type="button"
              onClick={refetchHealth}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#121B2D] border border-[#253554] rounded text-slate-200"
            >
              <RefreshCw className="w-3 h-3" /> Check
            </button>
          </div>
          <div className="space-y-2 pt-1">
            {[
              ['Application Service', backendOnline ? 'Online' : 'Offline', backendOnline ? 'green' : 'red'],
              ['Database', readiness?.database === 'connected' ? 'Connected' : 'Disconnected', readiness?.database === 'connected' ? 'green' : 'red'],
              ['Inspection Engine', readiness?.yolo_model_loaded ? readiness.active_model_version ?? 'Ready' : 'Not Configured', readiness?.yolo_model_loaded ? 'green' : 'amber'],
              ['File Storage', readiness?.storage_writable ? 'Ready' : 'Unavailable', readiness?.storage_writable ? 'green' : 'amber'],
            ].map(([label, value, tone]) => (
              <div key={String(label)} className="flex items-center justify-between py-1.5 border-b border-[#162035]">
                <span className="text-slate-400">{label}</span>
                <StatusLabel tone={tone as 'green' | 'red' | 'amber' | 'slate'} label={String(value)} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
