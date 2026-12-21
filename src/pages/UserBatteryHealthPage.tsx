import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Info, Plus } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useToast } from '../context/ToastContext';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';

export const UserBatteryHealthPage: React.FC = () => {
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const [batterySerial, setBatterySerial] = useState('');
  const [voltageV, setVoltageV] = useState('');
  const [temperatureC, setTemperatureC] = useState('');
  const [capacityMah, setCapacityMah] = useState('');
  const [socPct, setSocPct] = useState('');
  const [sohPct, setSohPct] = useState('');
  const [measurementSource, setMeasurementSource] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const healthQuery = useQuery({
    queryKey: ['user', 'battery-health'],
    queryFn: api.userBatteryHealth,
  });

  const dashboardQuery = useQuery({
    queryKey: ['user', 'dashboard'],
    queryFn: api.userDashboard,
  });

  const inspectionsQuery = useQuery({
    queryKey: ['user', 'inspections', 'health-summary'],
    queryFn: () => api.userInspections({ page: 1, page_size: 50 }),
  });

  const addMutation = useMutation({
    mutationFn: api.addBatteryHealth,
    onSuccess: (created) => {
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
      pushToast({
        tone: 'success',
        title: `Measurement logged for ${created.battery_serial}`,
        description: `Source: ${created.measurement_source}`,
      });
    },
    onError: (err) => setFormError(parseApiError(err).message),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!batterySerial.trim() || !measurementSource.trim()) {
      setFormError('Battery serial and measurement source are required.');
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

  const dash = dashboardQuery.data;
  const inspections = inspectionsQuery.data?.items ?? [];
  const records = healthQuery.data ?? [];

  const visualConditionTrends = useMemo(() => {
    return (dash?.trends ?? []).filter((t) => t.passed > 0 || t.failed > 0 || t.hold > 0);
  }, [dash?.trends]);

  const visualPassRate =
    dash && dash.total_scans > 0
      ? `${((dash.successful_inspections / dash.total_scans) * 100).toFixed(1)}%`
      : '0.0%';

  if (healthQuery.isLoading) return <LoadingStatePanel label="Loading battery health records..." />;
  if (healthQuery.isError) {
    const parsed = parseApiError(healthQuery.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void healthQuery.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void healthQuery.refetch()} />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-100">Battery Health Intelligence</h1>
        <p className="text-xs text-slate-400 mt-0.5">
          Visual inspection condition trends kept strictly separate from measured electrical/BMS telemetry.
        </p>
      </div>

      {/* Explicit Scientific Boundary Notice */}
      <div className="p-3.5 rounded-lg bg-[#0D1422] border border-cyan-500/30 flex items-start gap-2.5 text-xs text-slate-300">
        <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          Visual camera inspections evaluate physical enclosure, terminals, busbars, and thermal strip condition only — they never infer State of Charge (SOC), State of Health (SOH), voltage, or remaining useful life. Electrical health figures below reflect actual recorded multimeter or BMS readings.
        </p>
      </div>

      {/* Section A: Visual Inspection Condition Trends */}
      <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Visual Inspection Condition Summary</h2>
            <p className="text-[11px] text-slate-400 mt-0.5">Derived strictly from saved AI visual inspection records.</p>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
            <span className="text-slate-300">Scans: {dash?.total_scans ?? 0}</span>
            <span className="text-emerald-400">Pass Rate: {visualPassRate}</span>
            <span className="text-red-400">Failures: {dash?.failed_inspections ?? 0}</span>
          </div>
        </div>

        <div className="grid lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7">
            {visualConditionTrends.length === 0 ? (
              <EmptyDataPanel message="No visual inspection history recorded yet." />
            ) : (
              <div className="h-[220px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={visualConditionTrends}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E2B45" />
                    <XAxis dataKey="date" stroke="#64748B" fontSize={11} />
                    <YAxis stroke="#64748B" fontSize={11} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0A101D', borderColor: '#253554', fontSize: '12px' }}
                    />
                    <Bar dataKey="passed" stackId="a" fill="#10B981" name="OK / Passed" />
                    <Bar dataKey="hold" stackId="a" fill="#F59E0B" name="Needs Review" />
                    <Bar dataKey="failed" stackId="a" fill="#EF4444" name="Defects" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div className="lg:col-span-5">
            <div className="text-[11px] font-medium text-slate-400 mb-2">Recent Battery Condition Timeline</div>
            {inspections.length === 0 ? (
              <EmptyDataPanel message="No visual inspection timeline available." />
            ) : (
              <div className="max-h-[210px] overflow-y-auto divide-y divide-[#18233A] border border-[#1E2B45] rounded-md text-xs">
                {inspections.slice(0, 12).map((insp) => (
                  <div key={insp.id} className="px-3 py-2 bg-[#0A101D] flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono text-slate-200 truncate">
                        {insp.battery_serial || insp.id.slice(0, 8)}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {new Date(insp.created_at).toLocaleString()} · {insp.defect_count ?? 0} defect(s)
                      </div>
                    </div>
                    <span
                      className={`font-mono font-semibold text-[11px] shrink-0 ${
                        insp.overall_status === 'PASS'
                          ? 'text-emerald-400'
                          : insp.overall_status === 'FAIL'
                            ? 'text-red-400'
                            : 'text-amber-400'
                      }`}
                    >
                      {insp.overall_status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Section B: Measured Electrical / BMS Logs */}
      <form onSubmit={handleSubmit} className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-4 text-xs">
        <div>
          <h2 className="text-sm font-semibold text-slate-100">Log Electrical / Sensor Measurement</h2>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Record multimeter, thermal probe, or BMS telemetry readings under your account.
          </p>
        </div>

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
            <label className="block text-slate-400 mb-1">Measurement Source *</label>
            <input
              type="text"
              required
              value={measurementSource}
              onChange={(e) => setMeasurementSource(e.target.value)}
              placeholder="e.g. Multimeter / BMS"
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
        <EmptyDataPanel message="No electrical or BMS measurements recorded yet." />
      ) : (
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#0A101D] border-b border-[#1E2B45] text-[11px] font-mono text-slate-400">
              <tr>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Battery Serial</th>
                <th className="px-4 py-3">Voltage</th>
                <th className="px-4 py-3">Temp</th>
                <th className="px-4 py-3">Capacity</th>
                <th className="px-4 py-3">SOC / SOH</th>
                <th className="px-4 py-3">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#18233A] font-mono tabular-nums">
              {records.map((rec) => (
                <tr key={rec.id} className="hover:bg-[#111A2C]">
                  <td className="px-4 py-3 whitespace-nowrap text-slate-300">
                    {new Date(rec.measured_at).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-cyan-300">{rec.battery_serial}</td>
                  <td className="px-4 py-3 text-slate-300">{rec.voltage_v != null ? `${rec.voltage_v} V` : '—'}</td>
                  <td className="px-4 py-3 text-slate-300">
                    {rec.temperature_c != null ? `${rec.temperature_c} °C` : '—'}
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    {rec.capacity_mah != null ? `${rec.capacity_mah} mAh` : '—'}
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    {rec.soc_pct != null ? `${rec.soc_pct}%` : '—'} / {rec.soh_pct != null ? `${rec.soh_pct}%` : '—'}
                  </td>
                  <td className="px-4 py-3 font-sans text-slate-400">{rec.measurement_source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
