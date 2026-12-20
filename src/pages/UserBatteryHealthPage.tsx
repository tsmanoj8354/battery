import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BatteryCharging, Plus } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const UserBatteryHealthPage: React.FC = () => {
  const queryClient = useQueryClient();
  const [batterySerial, setBatterySerial] = useState('');
  const [voltageV, setVoltageV] = useState('');
  const [temperatureC, setTemperatureC] = useState('');
  const [capacityMah, setCapacityMah] = useState('');
  const [socPct, setSocPct] = useState('');
  const [sohPct, setSohPct] = useState('');
  const [measurementSource, setMeasurementSource] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['user', 'battery-health'],
    queryFn: api.userBatteryHealth,
  });

  const addMutation = useMutation({
    mutationFn: api.addBatteryHealth,
    onSuccess: () => {
      setBatterySerial('');
      setVoltageV('');
      setTemperatureC('');
      setCapacityMah('');
      setSocPct('');
      setSohPct('');
      setMeasurementSource('');
      setNotes('');
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: ['user', 'battery-health'] });
    },
    onError: (err) => setFormError(parseApiError(err).message),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!batterySerial.trim() || !measurementSource.trim()) {
      setFormError('Battery serial and actual measurement source/instrument are required.');
      return;
    }
    const parseOpt = (val: string) => (val.trim() === '' ? null : Number(val));
    addMutation.mutate({
      battery_serial: batterySerial.trim(),
      voltage_v: parseOpt(voltageV),
      temperature_c: parseOpt(temperatureC),
      capacity_mah: parseOpt(capacityMah),
      soc_pct: parseOpt(socPct),
      soh_pct: parseOpt(sohPct),
      measurement_source: measurementSource.trim(),
      notes: notes.trim() || undefined,
    });
  };

  if (query.isLoading) return <LoadingStatePanel label="Loading battery health records..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const records = query.data ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Battery Health Log</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Record real measured telemetry from your BMS or bench instruments. BattGuard Edge never estimates or fabricates
            voltage, temperature, SOC, or SOH values.
          </p>
        </div>
        <BatteryCharging className="w-5 h-5 text-cyan-400" />
      </div>

      <form onSubmit={handleSubmit} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4 text-xs">
        <h2 className="text-sm font-semibold text-slate-100">Log Verified Measurement</h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div>
            <label className="block text-slate-400 mb-1">Battery Serial *</label>
            <input
              type="text"
              required
              value={batterySerial}
              onChange={(e) => setBatterySerial(e.target.value)}
              placeholder="BATT-001"
              className="w-full px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Measurement Source / Tool *</label>
            <input
              type="text"
              required
              value={measurementSource}
              onChange={(e) => setMeasurementSource(e.target.value)}
              placeholder="e.g. Fluke 87V / BMS CAN"
              className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Voltage (V)</label>
            <input
              type="number"
              step="any"
              value={voltageV}
              onChange={(e) => setVoltageV(e.target.value)}
              className="w-full px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Temperature (°C)</label>
            <input
              type="number"
              step="any"
              value={temperatureC}
              onChange={(e) => setTemperatureC(e.target.value)}
              className="w-full px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Capacity (mAh)</label>
            <input
              type="number"
              step="any"
              value={capacityMah}
              onChange={(e) => setCapacityMah(e.target.value)}
              className="w-full px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">SOC (%)</label>
            <input
              type="number"
              step="any"
              min="0"
              max="100"
              value={socPct}
              onChange={(e) => setSocPct(e.target.value)}
              className="w-full px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">SOH (%)</label>
            <input
              type="number"
              step="any"
              min="0"
              max="100"
              value={sohPct}
              onChange={(e) => setSohPct(e.target.value)}
              className="w-full px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Notes (optional)</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded-md text-slate-100"
            />
          </div>
        </div>
        {formError && <p className="text-red-400">{formError}</p>}
        <button
          type="submit"
          disabled={addMutation.isPending}
          className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
        >
          <Plus className="w-3.5 h-3.5" />
          {addMutation.isPending ? 'Saving...' : 'Save Measurement'}
        </button>
      </form>

      {records.length === 0 ? (
        <EmptyDataPanel message="No measured battery health readings recorded yet. Enter real readings above to track battery health over time." />
      ) : (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] uppercase font-mono text-slate-400">
              <tr>
                <th className="px-4 py-3">Measured At</th>
                <th className="px-4 py-3">Serial</th>
                <th className="px-4 py-3">Voltage</th>
                <th className="px-4 py-3">Temp</th>
                <th className="px-4 py-3">Capacity</th>
                <th className="px-4 py-3">SOC / SOH</th>
                <th className="px-4 py-3">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#18233A]">
              {records.map((rec) => (
                <tr key={rec.id}>
                  <td className="px-4 py-3 whitespace-nowrap text-slate-300">
                    {new Date(rec.measured_at).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-100">{rec.battery_serial}</td>
                  <td className="px-4 py-3 font-mono text-slate-300">{rec.voltage_v != null ? `${rec.voltage_v} V` : '—'}</td>
                  <td className="px-4 py-3 font-mono text-slate-300">
                    {rec.temperature_c != null ? `${rec.temperature_c} °C` : '—'}
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-300">
                    {rec.capacity_mah != null ? `${rec.capacity_mah} mAh` : '—'}
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-300">
                    {rec.soc_pct != null ? `${rec.soc_pct}%` : '—'} / {rec.soh_pct != null ? `${rec.soh_pct}%` : '—'}
                  </td>
                  <td className="px-4 py-3 text-slate-400">{rec.measurement_source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
