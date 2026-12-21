import React from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  ShieldAlert,
} from 'lucide-react';
import type { DetectionResult, InspectionResponse } from '../types/battguard';
import { StatusLabel } from './ServiceState';
import { isLocalizedBox, type ContainedMediaRect } from '../utils/cameraMetrics';

export interface InspectionFrameEntry {
  id: string;
  timestamp: string;
  previewUrl: string;
  width: number;
  height: number;
  label?: string;
  result: InspectionResponse;
}

export function boxColor(status: string, severity?: string | null): string {
  if (status === 'VERIFIED') return '#10B981';
  if (severity === 'HIGH' || status === 'DEFECT_HIGH') return '#EF4444';
  if (severity === 'MEDIUM' || status === 'DEFECT_MEDIUM') return '#F97316';
  if (status === 'LOW_CONFIDENCE' || severity === 'LOW') return '#F59E0B';
  return '#EF4444';
}

function severityTextClass(status: string, severity?: string | null): string {
  if (status === 'VERIFIED') return 'text-emerald-400';
  if (severity === 'HIGH' || status === 'DEFECT_HIGH') return 'text-red-400';
  if (severity === 'MEDIUM' || status === 'DEFECT_MEDIUM') return 'text-orange-400';
  if (status === 'LOW_CONFIDENCE' || severity === 'LOW') return 'text-amber-400';
  return 'text-slate-300';
}

function defectStatusLabel(res: InspectionResponse): string {
  if (res.overall_status === 'PASS') return 'No Defects Detected';
  const defectCount = res.detections.filter((d) => d.verification_status !== 'VERIFIED').length;
  if (defectCount > 0) return `${defectCount} Defect${defectCount === 1 ? '' : 's'} Found`;
  return res.overall_status === 'FAIL' ? 'Defect Detected' : 'Review Required';
}

interface OverlayProps {
  detections: Array<{ det: DetectionResult; idx: number }>;
  mediaRect: ContainedMediaRect;
  selectedDefectIdx: number | null;
}

export const LocalizedDetectionOverlay: React.FC<OverlayProps> = ({
  detections,
  mediaRect,
  selectedDefectIdx,
}) => {
  if (detections.length === 0 || mediaRect.width <= 0 || mediaRect.height <= 0) {
    return null;
  }
  return (
    <div
      className="pointer-events-none absolute"
      style={{
        left: mediaRect.left,
        top: mediaRect.top,
        width: mediaRect.width,
        height: mediaRect.height,
      }}
    >
      {detections.map(({ det, idx }) => {
        const [x1, y1, x2, y2] = det.bbox_xyxy;
        const stroke = boxColor(det.verification_status, det.severity);
        const isSelected = selectedDefectIdx === idx;
        const confText = det.confidence > 0 ? ` ${(det.confidence * 100).toFixed(0)}%` : '';
        const labelTop = y1 < 0.08;
        return (
          <div
            key={det.id ?? idx}
            style={{
              left: `${x1 * 100}%`,
              top: `${y1 * 100}%`,
              width: `${(x2 - x1) * 100}%`,
              height: `${(y2 - y1) * 100}%`,
              borderColor: stroke,
              boxShadow: isSelected ? `0 0 0 2px ${stroke}, inset 0 0 18px ${stroke}33` : undefined,
            }}
            className={`absolute border-2 rounded-sm transition-shadow ${isSelected ? 'z-20' : 'z-10'}`}
          >
            <span
              style={{ backgroundColor: stroke }}
              className={`absolute left-0 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-950 whitespace-nowrap rounded-sm ${
                labelTop ? 'top-0.5' : '-top-5'
              }`}
            >
              {det.class_name}
              {confText}
            </span>
          </div>
        );
      })}
    </div>
  );
};

export const UnlocalizedNoticeStrip: React.FC<{
  detections: Array<{ det: DetectionResult; idx: number }>;
}> = ({ detections }) => {
  if (detections.length === 0) return null;
  return (
    <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex flex-wrap gap-1.5">
      {detections.slice(0, 3).map(({ det, idx }) => (
        <span
          key={det.id ?? idx}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#060911]/85 border border-amber-500/40 text-[10px] font-mono text-amber-200"
        >
          <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
          <span>
            {det.class_name}
            {det.location && det.location !== 'Not localized' ? ` · ${det.location}` : ' · Frame-wide'}
          </span>
        </span>
      ))}
      {detections.length > 3 && (
        <span className="px-2 py-0.5 rounded bg-[#060911]/85 border border-[#253554] text-[10px] font-mono text-slate-300">
          +{detections.length - 3} more
        </span>
      )}
    </div>
  );
};

interface InspectionResultsPanelProps {
  title: string;
  emptyHint: string;
  emptyBullets: string[];
  result: InspectionResponse | null;
  selectedDefectIdx: number | null;
  onSelectDefect: (idx: number | null) => void;
  showDetails: boolean;
  onToggleDetails: () => void;
  localizedCount: number;
  activeModelFallback?: string | null;
  sopStepNumber: number;
  fps?: number | null;
  sharpness?: number | null;
  brightness?: number | null;
  downloadUrl?: string | null;
  downloadName?: string;
}

export const InspectionResultsPanel: React.FC<InspectionResultsPanelProps> = ({
  title,
  emptyHint,
  emptyBullets,
  result,
  selectedDefectIdx,
  onSelectDefect,
  showDetails,
  onToggleDetails,
  localizedCount,
  activeModelFallback,
  sopStepNumber,
  fps,
  sharpness,
  brightness,
  downloadUrl,
  downloadName,
}) => {
  return (
    <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg flex flex-col">
      <div className="px-4 py-3 border-b border-[#1E2B45] flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-100">{title}</h3>
        {result && (
          <StatusLabel
            tone={result.overall_status === 'PASS' ? 'green' : result.overall_status === 'HOLD' ? 'amber' : 'red'}
            label={result.overall_status}
          />
        )}
      </div>

      <div className="flex-1 p-4 space-y-3 overflow-y-auto max-h-[560px] text-xs">
        {!result ? (
          <div className="space-y-2 text-slate-400">
            <p className="leading-relaxed">{emptyHint}</p>
            <ul className="text-[11px] space-y-1.5 pt-3 border-t border-[#1A253D] text-slate-400 list-disc list-inside">
              {emptyBullets.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-2.5 rounded bg-[#0A101D] border border-[#1E2B45]">
                <div className="text-[11px] text-slate-500">Inspection ID</div>
                <div className="font-mono tabular-nums text-slate-200 truncate">{result.id.slice(0, 8)}</div>
              </div>
              <div className="p-2.5 rounded bg-[#0A101D] border border-[#1E2B45]">
                <div className="text-[11px] text-slate-500">Defect Status</div>
                <div className="text-slate-200">{defectStatusLabel(result)}</div>
              </div>
            </div>

            {result.image_quality && (
              <div className="flex items-center justify-between text-[11px] text-slate-400 border-b border-[#1A253D] pb-2">
                <span>AI Image Quality</span>
                <span
                  className={`font-mono font-semibold ${
                    result.image_quality === 'GOOD' ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {result.image_quality}
                </span>
              </div>
            )}

            {result.human_review_required && (
              <div className="p-2.5 rounded bg-amber-950/25 border border-amber-500/35 text-amber-100 flex items-start gap-2 text-[11px]">
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold text-amber-300">Human Review Required</div>
                  {result.human_review_reason && (
                    <p className="text-slate-300 mt-0.5 leading-relaxed">{result.human_review_reason}</p>
                  )}
                </div>
              </div>
            )}

            {result.orientation_summary && (
              <div className="p-2.5 rounded bg-[#0A101D] border border-[#1E2B45] text-slate-300 leading-relaxed">
                {result.orientation_summary}
              </div>
            )}

            {result.detections.length === 0 ? (
              <p className="text-emerald-300/90">No defects reported in visible areas.</p>
            ) : (
              <div className="space-y-2">
                <div className="text-[11px] text-slate-400 font-medium">
                  Detections ({result.detections.length})
                </div>
                {result.detections.map((d, i) => {
                  const localized = isLocalizedBox(d.bbox_xyxy, d.is_localized);
                  const isSelected = selectedDefectIdx === i;
                  return (
                    <button
                      key={d.id ?? i}
                      type="button"
                      onClick={() => onSelectDefect(isSelected ? null : i)}
                      className={`w-full text-left p-2.5 rounded bg-[#0A101D] border transition-colors space-y-1 ${
                        isSelected ? 'border-cyan-400' : 'border-[#1A253D] hover:border-[#2C3E63]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-medium text-slate-100">{d.class_name}</div>
                        <span className={`shrink-0 text-[10px] font-mono font-semibold ${severityTextClass(d.verification_status, d.severity)}`}>
                          {d.severity && d.severity !== 'UNKNOWN' ? d.severity : d.verification_status}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        <span>
                          {d.location && d.location !== 'Not localized'
                            ? d.location
                            : localized
                              ? 'Localized region'
                              : 'Frame-wide observation'}
                        </span>
                        {d.confidence > 0 && (
                          <span className="font-mono tabular-nums text-cyan-300">
                            {(d.confidence * 100).toFixed(1)}%
                          </span>
                        )}
                      </div>
                      {d.explanation && (
                        <p className="text-[11px] text-slate-300 leading-relaxed pt-0.5">{d.explanation}</p>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {result.recommendations && result.recommendations.length > 0 && (
              <div className="pt-2 border-t border-[#1E2B45] space-y-1.5">
                <div className="text-[11px] text-slate-400 font-medium">Recommended Actions</div>
                <ul className="space-y-1 text-[11px] text-slate-300 list-disc list-inside">
                  {result.recommendations.map((rec, i) => (
                    <li key={i} className="leading-relaxed">
                      {rec}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="pt-2 border-t border-[#1E2B45]">
              <button
                type="button"
                onClick={onToggleDetails}
                className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 whitespace-nowrap"
              >
                {showDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                {showDetails ? 'Hide Inspection Details' : 'Inspection Details'}
              </button>
              {showDetails && (
                <div className="mt-2.5 p-2.5 rounded bg-[#0A101D] border border-[#1E2B45] grid grid-cols-2 gap-2 text-[11px] font-mono tabular-nums text-slate-300">
                  {typeof fps === 'number' && <div>Rate: {fps.toFixed(2)} fps</div>}
                  <div>Latency: {result.inference_ms.toFixed(0)} ms</div>
                  <div>Localized: {localizedCount}/{result.detections.length}</div>
                  <div>Step: {result.sop_step_number ?? sopStepNumber}</div>
                  <div className="col-span-2 truncate">
                    Model: {result.model_version ?? activeModelFallback ?? '—'}
                  </div>
                  {typeof sharpness === 'number' && typeof brightness === 'number' && (
                    <>
                      <div>Sharpness: {sharpness}</div>
                      <div>Luma: {brightness}/255</div>
                    </>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {downloadUrl && (
        <div className="p-3 border-t border-[#1E2B45]">
          <a
            href={downloadUrl}
            download={downloadName || 'inspection-frame.jpg'}
            className="inline-flex items-center gap-1.5 text-xs text-cyan-400 hover:text-cyan-300 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Download Frame
          </a>
        </div>
      )}
    </div>
  );
};
