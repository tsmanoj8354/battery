import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Info,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { GroqBatteryAnalysisResult, GroqLocalizedComponent } from '../types/battguard';
import { isValidNormalizedBox } from './VisualDetectionOverlay';
import {
  computeComponentCounts,
  deriveOverallStatus,
  formatOverallConditionTitle,
  statusBadgeMeta,
} from '../utils/detectionResults';

interface DetectionSummaryPanelProps {
  result: GroqBatteryAnalysisResult | null;
  components: GroqLocalizedComponent[];
  localizedBoxCount: number;
  selectedBoxKey: string | null;
  onSelectBoxKey: (key: string | null) => void;
  modelLabel?: string | null;
  emptyTitle: string;
  emptyDescription: string;
  listRef?: React.RefObject<HTMLDivElement | null>;
}

/**
 * Shared AI Component Intelligence panel used by Live Scan and Upload & Scan.
 * Displays overall condition (OK / NOT_OK / NEEDS_REVIEW), verified component counts,
 * expandable interactive component rows synced with bounding boxes, and defect records.
 */
export const DetectionSummaryPanel: React.FC<DetectionSummaryPanelProps> = ({
  result,
  components,
  localizedBoxCount,
  selectedBoxKey,
  onSelectBoxKey,
  modelLabel,
  emptyTitle,
  emptyDescription,
  listRef,
}) => {
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const counts = computeComponentCounts(components);
  const overallStatus = result ? deriveOverallStatus(result) : null;
  const overallBadge = overallStatus ? statusBadgeMeta(overallStatus) : null;
  const overallLabel = overallStatus ? formatOverallConditionTitle(overallStatus) : null;

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <aside className="bg-[#0D1422] border border-[#1E2B45] rounded-lg flex flex-col max-h-[840px]">
      <div className="px-4 py-3 border-b border-[#1E2B45] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Cpu className="w-4 h-4 text-cyan-400 shrink-0" />
          <h2 className="text-sm font-semibold text-slate-100 truncate">AI Component Intelligence</h2>
        </div>
        {(result?.model || modelLabel) && (
          <span className="text-[10px] font-mono text-slate-400 truncate max-w-[155px]">
            {result?.model || modelLabel}
          </span>
        )}
      </div>

      <div ref={listRef} className="p-4 space-y-4 text-xs overflow-y-auto flex-1">
        {/* Component Status Counts */}
        <div className="grid grid-cols-4 gap-2">
          <div className="p-2.5 rounded bg-[#0A101D] border border-[#1E2B45] text-center">
            <div className="text-[10px] text-slate-400">Detected</div>
            <div className="text-base font-bold font-mono tabular-nums text-slate-100 mt-0.5">
              {counts.total}
            </div>
          </div>
          <div className="p-2.5 rounded bg-emerald-950/20 border border-emerald-500/30 text-center">
            <div className="text-[10px] text-emerald-300">OK</div>
            <div className="text-base font-bold font-mono tabular-nums text-emerald-400 mt-0.5">
              {counts.ok}
            </div>
          </div>
          <div className="p-2.5 rounded bg-red-950/20 border border-red-500/30 text-center">
            <div className="text-[10px] text-red-300">Defects</div>
            <div className="text-base font-bold font-mono tabular-nums text-red-400 mt-0.5">
              {counts.defect}
            </div>
          </div>
          <div className="p-2.5 rounded bg-amber-950/20 border border-amber-500/30 text-center">
            <div className="text-[10px] text-amber-300">Review</div>
            <div className="text-base font-bold font-mono tabular-nums text-amber-400 mt-0.5">
              {counts.review}
            </div>
          </div>
        </div>

        {!result ? (
          <div className="py-10 text-center space-y-2 text-slate-400">
            <p className="text-sm font-medium text-slate-300">{emptyTitle}</p>
            <p className="text-xs max-w-xs mx-auto leading-relaxed">{emptyDescription}</p>
          </div>
        ) : (
          <>
            {/* Overall Battery Condition + Timestamp */}
            {overallBadge && overallLabel && (
              <div className={`p-3 rounded-md border flex items-start gap-2.5 ${overallBadge.box}`}>
                <overallBadge.Icon className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] opacity-80">Overall Battery Condition</div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-base font-bold font-mono tracking-tight">{overallLabel}</span>
                    {result.confidence !== null && (
                      <span className="text-xs font-mono tabular-nums">
                        {(result.confidence * 100).toFixed(1)}%
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] opacity-85 font-mono tabular-nums mt-1">
                    {new Date(result.analyzed_at).toLocaleString()}
                    {typeof result.inference_ms === 'number' ? ` · ${result.inference_ms} ms` : ''}
                  </div>
                </div>
              </div>
            )}

            {result.human_review_required && (
              <div className="p-2.5 rounded-md bg-amber-950/25 border border-amber-500/35 text-amber-100 flex items-start gap-2 text-[11px]">
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold text-amber-300">Human Review Required</div>
                  <p className="text-slate-300 mt-0.5 leading-relaxed">{result.human_review_reason}</p>
                </div>
              </div>
            )}

            <div className="p-2.5 rounded bg-[#0A101D] border border-[#1E2B45] text-[11px] text-slate-400 flex items-start gap-2">
              <Info className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {result.localization_note ||
                  'Approximate VLM-assisted bounding boxes from Groq Vision — not a calibrated object detector.'}
              </p>
            </div>

            {/* Interactive Expandable Component Rows */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] text-slate-400 font-medium">
                <span>Detected Components ({components.length})</span>
                <span className="font-mono text-[10px] tabular-nums">{localizedBoxCount} localized</span>
              </div>

              {components.length === 0 ? (
                <div className="p-3 rounded bg-[#0A101D] border border-[#1E2B45] text-slate-400">
                  No recognizable battery components were confirmed in this frame.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {components.map((comp, idx) => {
                    const key = `comp-${idx}`;
                    const meta = statusBadgeMeta(comp.status);
                    const isSelected = selectedBoxKey === key;
                    const isExpanded = Boolean(expandedKeys[key]) || Boolean(comp.defect_description && isSelected);
                    const hasBox = isValidNormalizedBox(comp.bounding_box);
                    const confLabel =
                      typeof comp.confidence === 'number' && Number.isFinite(comp.confidence)
                        ? `${(comp.confidence * 100).toFixed(1)}%`
                        : 'Not provided';

                    const StatusIcon =
                      comp.status === 'OK'
                        ? CheckCircle2
                        : comp.status === 'DEFECT'
                          ? XCircle
                          : AlertTriangle;

                    return (
                      <div
                        key={key}
                        data-det-key={key}
                        onMouseEnter={() => {
                          if (hasBox) onSelectBoxKey(key);
                        }}
                        onMouseLeave={() => {
                          if (selectedBoxKey === key && hasBox) onSelectBoxKey(null);
                        }}
                        className={`rounded border transition-colors ${
                          isSelected
                            ? 'bg-[#131F36] border-cyan-400/75'
                            : 'bg-[#0A101D] border-[#1E2B45] hover:border-[#2E4268]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 p-2.5">
                          <button
                            type="button"
                            onClick={() => onSelectBoxKey(isSelected ? null : key)}
                            className="min-w-0 flex-1 text-left flex items-center gap-2"
                          >
                            <StatusIcon className={`w-3.5 h-3.5 shrink-0 ${meta.text}`} />
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-slate-100 truncate">{comp.name}</div>
                              <div className="text-[10px] font-mono tabular-nums text-slate-400 mt-0.5">
                                Conf: {confLabel} · {hasBox ? 'Localized box' : 'Unlocalized'}
                              </div>
                            </div>
                          </button>

                          <div className="flex items-center gap-2 shrink-0">
                            <span className={`text-[10px] font-mono font-semibold ${meta.text}`}>
                              {comp.status}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleExpand(key)}
                              aria-label={isExpanded ? `Collapse ${comp.name}` : `Expand ${comp.name}`}
                              className="p-1 text-slate-400 hover:text-slate-100 rounded"
                            >
                              {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="px-2.5 pb-2.5 pt-2 border-t border-[#182238] space-y-1.5 text-[11px] text-slate-300">
                            <p className="leading-snug">
                              {comp.defect_description || 'No defect description returned for this component.'}
                            </p>
                            {hasBox && comp.bounding_box && (
                              <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                                Box: x={(comp.bounding_box.x * 100).toFixed(1)}% y={(comp.bounding_box.y * 100).toFixed(1)}% w={(comp.bounding_box.width * 100).toFixed(1)}% h={(comp.bounding_box.height * 100).toFixed(1)}%
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Separate Detected Defects Section */}
            <div className="space-y-2">
              <div className="text-[11px] text-slate-400 font-medium">
                Detected Defects ({result.detected_defects.length})
              </div>
              {result.detected_defects.length === 0 ? (
                <div className="p-2.5 rounded bg-[#0A101D] border border-[#1E2B45] text-emerald-300 text-[11px]">
                  No visible defects reported in this image.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {result.detected_defects.map((defect, idx) => (
                    <div
                      key={`${defect.name}-${idx}`}
                      className="p-2.5 rounded bg-red-950/15 border border-red-500/30 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-red-200">{defect.name}</span>
                        <span className="text-[10px] font-mono text-red-400">{defect.severity}</span>
                      </div>
                      {defect.location && (
                        <div className="text-[10px] font-mono text-slate-400">
                          Location: {defect.location}
                        </div>
                      )}
                      {defect.explanation && (
                        <p className="text-[11px] text-slate-300 leading-snug">{defect.explanation}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-1">
              <div className="text-[11px] text-slate-400 font-medium">Inspection Summary</div>
              <p className="p-2.5 rounded bg-[#0A101D] border border-[#1E2B45] text-slate-300 leading-relaxed text-[11px]">
                {result.inspection_summary}
              </p>
            </div>
          </>
        )}
      </div>
    </aside>
  );
};

export const ComponentAnalysisPanel = DetectionSummaryPanel;
