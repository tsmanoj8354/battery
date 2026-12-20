import React, { useRef, useState } from 'react';
import JSZip from 'jszip';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileArchive, ShieldCheck, Trash2, UploadCloud } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useStation } from '../context/StationContext';
import {
  EmptyDataPanel,
  ErrorStatePanel,
  LoadingStatePanel,
  ServiceStateNotice,
  StatusLabel,
} from '../components/ServiceState';

interface PreFlightReport {
  fileName: string;
  imageCount: number;
  labelCount: number;
  hasDataYaml: boolean;
  unsafePaths: string[];
  invalidBoxes: string[];
  missingLabels: string[];
  duplicateHashes: number;
}

const BATTERY_CLASSES = [
  'Battery Cell',
  'Positive Terminal',
  'Negative Terminal',
  'Connector',
  'Insulation Layer',
  'Mounting Bracket',
  'Incorrect Orientation',
  'Missing Component',
];

async function sha256Buffer(buffer: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const DatasetManagementPage: React.FC = () => {
  const { backendOnline } = useStation();
  const { can } = useAuth();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [datasetName, setDatasetName] = useState('');
  const [version, setVersion] = useState('v1.0');
  const [trainPct, setTrainPct] = useState(70);
  const [valPct, setValPct] = useState(20);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [preFlight, setPreFlight] = useState<PreFlightReport | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);

  const datasetsQuery = useQuery({
    queryKey: ['datasets'],
    queryFn: api.listDatasets,
    enabled: backendOnline,
    retry: false,
  });

  const uploadMutation = useMutation({
    mutationFn: api.uploadDataset,
    onSuccess: () => {
      setMessage({ tone: 'ok', text: 'Dataset uploaded and stored on persistent backend volume.' });
      setSelectedFile(null);
      setPreFlight(null);
      void qc.invalidateQueries({ queryKey: ['datasets'] });
    },
    onError: (err) => setMessage({ tone: 'error', text: parseApiError(err).message }),
  });

  const validateMutation = useMutation({
    mutationFn: api.validateDataset,
    onSuccess: (dv) => {
      setMessage({
        tone: dv.status === 'ready' ? 'ok' : 'error',
        text: `Validated ${dv.name} (${dv.version}): status=${dv.status}, invalid=${dv.invalid_count}, duplicates=${dv.duplicate_count}.`,
      });
      void qc.invalidateQueries({ queryKey: ['datasets'] });
    },
    onError: (err) => setMessage({ tone: 'error', text: parseApiError(err).message }),
  });

  const deleteMutation = useMutation({
    mutationFn: api.deleteDataset,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['datasets'] }),
    onError: (err) => setMessage({ tone: 'error', text: parseApiError(err).message }),
  });

  const inspectZipClientSide = async (file: File) => {
    setSelectedFile(file);
    setMessage(null);
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setPreFlight(null);
      return;
    }
    try {
      const zip = await JSZip.loadAsync(file);
      const unsafePaths: string[] = [];
      const invalidBoxes: string[] = [];
      const imgBases = new Set<string>();
      const lblBases = new Set<string>();
      const seenHashes = new Set<string>();
      let duplicateHashes = 0;
      let hasDataYaml = false;

      for (const [entryPath, obj] of Object.entries(zip.files)) {
        if (entryPath.includes('..') || entryPath.startsWith('/') || entryPath.includes('\\')) {
          unsafePaths.push(entryPath);
          continue;
        }
        if (obj.dir) continue;
        const lower = entryPath.toLowerCase();
        const name = entryPath.split('/').pop() ?? entryPath;
        const base = name.replace(/\.[^.]+$/, '');
        if (lower.endsWith('data.yaml') || lower.endsWith('data.yml')) {
          hasDataYaml = true;
        } else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.png')) {
          imgBases.add(base);
          const buf = await obj.async('arraybuffer');
          const hash = await sha256Buffer(buf);
          if (seenHashes.has(hash)) duplicateHashes++;
          seenHashes.add(hash);
        } else if (lower.endsWith('.txt') && !lower.endsWith('classes.txt')) {
          lblBases.add(base);
          const txt = await obj.async('string');
          txt.split('\n').forEach((line, i) => {
            const trimmed = line.trim();
            if (!trimmed) return;
            const parts = trimmed.split(/\s+/).map(Number);
            if (parts.length !== 5 || parts.some((n) => Number.isNaN(n))) {
              invalidBoxes.push(`${name}:${i + 1} invalid column count`);
              return;
            }
            const [, cx, cy, w, h] = parts;
            if (cx < 0 || cx > 1 || cy < 0 || cy > 1 || w <= 0 || w > 1 || h <= 0 || h > 1) {
              invalidBoxes.push(`${name}:${i + 1} coords outside [0..1]`);
            }
          });
        }
      }

      const missingLabels = Array.from(imgBases).filter((b) => !lblBases.has(b));
      setPreFlight({
        fileName: file.name,
        imageCount: imgBases.size,
        labelCount: lblBases.size,
        hasDataYaml,
        unsafePaths,
        invalidBoxes,
        missingLabels,
        duplicateHashes,
      });
    } catch {
      setMessage({ tone: 'error', text: 'Failed to parse ZIP archive. Ensure it is a valid ZIP file.' });
    }
  };

  const handleUpload = () => {
    if (!selectedFile) {
      setMessage({ tone: 'error', text: 'Select a ZIP dataset or image file first.' });
      return;
    }
    if (preFlight && preFlight.unsafePaths.length > 0) {
      setMessage({ tone: 'error', text: 'Upload blocked: ZIP contains unsafe path-traversal entries.' });
      return;
    }
    const testPct = Math.max(0, 100 - trainPct - valPct);
    const form = new FormData();
    form.append('file', selectedFile);
    form.append('name', datasetName.trim() || selectedFile.name.replace(/\.[^.]+$/, ''));
    form.append('version', version.trim() || 'v1.0');
    form.append('train_split_pct', String(trainPct));
    form.append('val_split_pct', String(valPct));
    form.append('test_split_pct', String(testPct));
    uploadMutation.mutate(form);
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-semibold text-slate-100">Dataset Management</h2>
        <p className="text-xs text-slate-400 mt-1">
          Runs real browser pre-flight ZIP validation (path-traversal check, YOLO bounds, missing labels, SHA-256 duplicates) and persists uploads to FastAPI object storage.
        </p>
      </div>

      {!backendOnline && (
        <ServiceStateNotice
          missingRequirement="Pre-flight ZIP validation runs locally in your browser. Saving datasets for training requires the FastAPI backend and mounted persistent volume."
          onRetry={() => void datasetsQuery.refetch()}
        />
      )}

      {message && (
        <div
          className={`px-4 py-2.5 rounded border text-xs ${
            message.tone === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
              : 'bg-red-500/10 border-red-500/35 text-red-300'
          }`}
        >
          {message.text}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 items-start">
        {/* Upload panel */}
        <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-5 space-y-3.5 text-xs">
          <h3 className="text-sm font-semibold text-slate-100">Upload Dataset Version</h3>

          <input
            type="text"
            placeholder="Dataset name"
            value={datasetName}
            onChange={(e) => setDatasetName(e.target.value)}
            className="w-full px-3 py-2 bg-[#0A101D] border border-[#253554] rounded text-slate-100"
          />
          <input
            type="text"
            placeholder="Version (e.g. v3.2)"
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            className="w-full px-3 py-2 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100"
          />

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="text-[11px] text-slate-400">Train %</label>
              <input type="number" min={10} max={90} value={trainPct} onChange={(e) => setTrainPct(Number(e.target.value))} className="w-full px-2 py-1.5 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100" />
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Val %</label>
              <input type="number" min={5} max={50} value={valPct} onChange={(e) => setValPct(Number(e.target.value))} className="w-full px-2 py-1.5 font-mono bg-[#0A101D] border border-[#253554] rounded text-slate-100" />
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Test %</label>
              <input type="number" readOnly value={Math.max(0, 100 - trainPct - valPct)} className="w-full px-2 py-1.5 font-mono bg-[#070B14] border border-[#1A253D] rounded text-slate-400" />
            </div>
          </div>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="w-full py-6 px-4 rounded-md border border-dashed border-[#2C3F66] bg-[#0A101D] hover:border-cyan-400 text-center space-y-1.5 transition-colors"
          >
            <FileArchive className="w-6 h-6 text-cyan-400 mx-auto" />
            <div className="text-slate-200 font-medium">{selectedFile ? selectedFile.name : 'Choose ZIP Archive or Image'}</div>
            <div className="text-[11px] text-slate-500">Expected: images/ + labels/ + data.yaml</div>
          </button>
          <input ref={fileRef} type="file" accept=".zip,image/jpeg,image/png,image/jpg" className="hidden" onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void inspectZipClientSide(f);
            e.target.value = '';
          }} />

          <button
            type="button"
            disabled={!backendOnline || !can('datasets:manage') || !selectedFile || uploadMutation.isPending}
            onClick={handleUpload}
            className="w-full inline-flex items-center justify-center gap-1.5 py-2 font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
          >
            <UploadCloud className="w-4 h-4" />
            {uploadMutation.isPending ? 'Uploading...' : 'Upload to Persistent Storage'}
          </button>
        </div>

        {/* Pre-flight report & registered datasets */}
        <div className="xl:col-span-2 space-y-4">
          {preFlight && (
            <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">Client Pre-Flight ZIP Audit: {preFlight.fileName}</h3>
                {preFlight.unsafePaths.length === 0 && preFlight.invalidBoxes.length === 0 ? (
                  <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                    <CheckCircle2 className="w-4 h-4" /> Structure OK
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-red-400 font-medium">
                    <AlertTriangle className="w-4 h-4" /> Issues Found
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
                <div className="p-2 rounded bg-[#0A101D] border border-[#1A253D]">Images: {preFlight.imageCount}</div>
                <div className="p-2 rounded bg-[#0A101D] border border-[#1A253D]">Labels: {preFlight.labelCount}</div>
                <div className="p-2 rounded bg-[#0A101D] border border-[#1A253D]">Duplicates: {preFlight.duplicateHashes}</div>
                <div className="p-2 rounded bg-[#0A101D] border border-[#1A253D]">data.yaml: {preFlight.hasDataYaml ? 'Yes' : 'Missing'}</div>
              </div>
              {preFlight.unsafePaths.length > 0 && (
                <div className="text-red-400">Unsafe traversal paths blocked: {preFlight.unsafePaths.join(', ')}</div>
              )}
              {preFlight.missingLabels.length > 0 && (
                <div className="text-amber-300">{preFlight.missingLabels.length} image(s) missing matching .txt label file.</div>
              )}
              {preFlight.invalidBoxes.length > 0 && (
                <div className="text-red-300">Invalid bounding boxes: {preFlight.invalidBoxes.slice(0, 5).join(' · ')}</div>
              )}
            </div>
          )}

          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#1E2B45] text-sm font-semibold text-slate-100">
              Registered Datasets (PostgreSQL)
            </div>
            {datasetsQuery.isLoading ? (
              <LoadingStatePanel label="Loading dataset versions..." />
            ) : datasetsQuery.isError ? (
              <div className="p-4">
                <ErrorStatePanel
                  message={parseApiError(datasetsQuery.error).message}
                  onRetry={() => void datasetsQuery.refetch()}
                />
              </div>
            ) : datasetsQuery.data && datasetsQuery.data.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0A101D] text-slate-400 border-b border-[#1E2B45]">
                    <tr>
                      <th className="py-2.5 px-3">Name</th>
                      <th className="py-2.5 px-3">Version</th>
                      <th className="py-2.5 px-3 text-right">Images</th>
                      <th className="py-2.5 px-3 text-right">Annotated</th>
                      <th className="py-2.5 px-3">Split</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#162035]">
                    {datasetsQuery.data.map((d) => (
                      <tr key={d.id} className="hover:bg-[#121B2D]">
                        <td className="py-2.5 px-3 font-medium text-slate-100">{d.name}</td>
                        <td className="py-2.5 px-3 font-mono text-cyan-300">{d.version}</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right">{d.image_count}</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-right">{d.annotated_count}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-400">{d.train_split_pct}/{d.val_split_pct}/{d.test_split_pct}</td>
                        <td className="py-2.5 px-3">
                          <StatusLabel tone={d.status === 'ready' ? 'green' : d.status === 'invalid' ? 'red' : 'amber'} label={d.status} />
                        </td>
                        <td className="py-2.5 px-3 flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={validateMutation.isPending}
                            onClick={() => validateMutation.mutate(d.id)}
                            className="p-1 text-slate-400 hover:text-cyan-400 disabled:opacity-40"
                            title="Re-validate dataset on disk"
                            aria-label={`Validate dataset ${d.name}`}
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteMutation.mutate(d.id)}
                            className="p-1 text-slate-400 hover:text-red-400"
                            aria-label={`Delete dataset ${d.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyDataPanel
                message="Upload a YOLO-structured ZIP archive to register your first aerospace battery dataset version."
              />
            )}
          </div>

          <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg p-4">
            <h3 className="text-xs font-semibold text-slate-300 mb-2">Standard Component Classes (8)</h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono text-slate-400">
              {BATTERY_CLASSES.map((name, i) => (
                <div key={name} className="px-2.5 py-1.5 rounded bg-[#0A101D] border border-[#1A253D] truncate">
                  {i}: {name}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
