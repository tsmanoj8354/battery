import { AlertTriangle, Camera, CheckCircle2, Loader2, ShieldAlert, XCircle } from 'lucide-react';
import type {
  DetectionResult,
  GroqBatteryAnalysisResult,
  GroqComponentStatus,
  GroqDefectSeverity,
  GroqLocalizedComponent,
} from '../types/battguard';
import { isValidNormalizedBox, type OverlayDetectionItem } from '../components/VisualDetectionOverlay';

export type DisplayStageStatus = 'IDLE' | 'PROCESSING' | 'ERROR' | GroqComponentStatus;

export function deriveOverallStatus(res: GroqBatteryAnalysisResult): GroqComponentStatus {
  if (res.overall_status === 'OK' || res.overall_status === 'DEFECT' || res.overall_status === 'NEEDS_REVIEW') {
    return res.overall_status;
  }
  if (res.inspection_status === 'POTENTIALLY_OK') return 'OK';
  if (res.inspection_status === 'DEFECT_SUSPECTED') return 'DEFECT';
  return 'NEEDS_REVIEW';
}

export function deriveComponents(res: GroqBatteryAnalysisResult): GroqLocalizedComponent[] {
  if (Array.isArray(res.components) && res.components.length > 0) {
    return res.components;
  }
  return (res.detected_components ?? []).map((name) => ({
    name,
    confidence: null,
    status: 'NEEDS_REVIEW' as const,
    defect_description: null,
    bounding_box: null,
  }));
}

export function defectSeverityToStatus(sev: GroqDefectSeverity): GroqComponentStatus {
  if (sev === 'HIGH' || sev === 'MEDIUM') return 'DEFECT';
  return 'NEEDS_REVIEW';
}

export function computeComponentCounts(components: GroqLocalizedComponent[]) {
  let ok = 0;
  let defect = 0;
  let review = 0;
  for (const c of components) {
    if (c.status === 'OK') ok += 1;
    else if (c.status === 'DEFECT') defect += 1;
    else review += 1;
  }
  return { total: components.length, ok, defect, review };
}

export function buildOverlayDetectionItems(
  result: GroqBatteryAnalysisResult | null,
  components: GroqLocalizedComponent[]
): OverlayDetectionItem[] {
  if (!result) return [];
  const items: OverlayDetectionItem[] = [];
  const compNames = new Set<string>();

  components.forEach((comp, idx) => {
    compNames.add(comp.name.toLowerCase());
    items.push({
      key: `comp-${idx}`,
      name: comp.name,
      confidence: comp.confidence,
      status: comp.status,
      bounding_box: comp.bounding_box,
      defect_description: comp.defect_description,
    });
  });

  (result.detected_defects ?? []).forEach((defect, idx) => {
    const box =
      defect.bounding_box ??
      (defect.bbox_xyxy && defect.bbox_xyxy.length === 4
        ? {
            x: defect.bbox_xyxy[0],
            y: defect.bbox_xyxy[1],
            width: defect.bbox_xyxy[2] - defect.bbox_xyxy[0],
            height: defect.bbox_xyxy[3] - defect.bbox_xyxy[1],
          }
        : null);
    if (compNames.has(defect.name.toLowerCase())) return;
    items.push({
      key: `def-${idx}`,
      name: defect.name,
      confidence: result.confidence,
      status: defectSeverityToStatus(defect.severity),
      bounding_box: box,
      defect_description: defect.explanation || defect.location,
    });
  });

  return items;
}

export function dbVerificationToComponentStatus(raw: string | null | undefined): GroqComponentStatus {
  const s = String(raw || '').toUpperCase();
  if (s === 'OK' || s === 'VERIFIED' || s === 'PASS') return 'OK';
  if (
    s === 'DEFECT' ||
    s === 'DEFECT_HIGH' ||
    s === 'DEFECT_MEDIUM' ||
    s === 'HIGH' ||
    s === 'MEDIUM' ||
    s === 'INCORRECT_ORIENTATION' ||
    s === 'MISSING_COMPONENT' ||
    s === 'OUT_OF_ZONE' ||
    s === 'FAIL'
  ) {
    return 'DEFECT';
  }
  return 'NEEDS_REVIEW';
}

export function buildOverlayItemsFromDbDetections(detections: DetectionResult[] | undefined): OverlayDetectionItem[] {
  if (!Array.isArray(detections) || detections.length === 0) return [];
  return detections.map((det, idx) => {
    let xyxy: number[] | null = null;
    if (Array.isArray(det.bbox_xyxy) && det.bbox_xyxy.length === 4) {
      xyxy = det.bbox_xyxy.map(Number);
    } else if (typeof det.bbox_xyxy === 'string') {
      try {
        const parsed = JSON.parse(det.bbox_xyxy);
        if (Array.isArray(parsed) && parsed.length === 4) xyxy = parsed.map(Number);
      } catch {
        xyxy = null;
      }
    }

    const box =
      xyxy && xyxy.every(Number.isFinite)
        ? {
            x: xyxy[0],
            y: xyxy[1],
            width: xyxy[2] - xyxy[0],
            height: xyxy[3] - xyxy[1],
          }
        : null;

    const conf =
      typeof det.confidence === 'number' && Number.isFinite(det.confidence) && det.confidence > 0
        ? det.confidence
        : null;

    return {
      key: `db-det-${det.id || idx}`,
      name: det.class_name,
      confidence: conf,
      status: dbVerificationToComponentStatus(det.verification_status),
      bounding_box: box,
      defect_description: det.explanation || det.detected_position || det.location || null,
    };
  });
}

export function countLocalizedBoxes(items: OverlayDetectionItem[]): number {
  return items.filter((i) => isValidNormalizedBox(i.bounding_box)).length;
}

export function formatOverallConditionTitle(status: GroqComponentStatus): string {
  if (status === 'OK') return 'OK';
  if (status === 'DEFECT') return 'NOT_OK';
  return 'NEEDS_REVIEW';
}

export function statusBadgeMeta(status: DisplayStageStatus) {
  switch (status) {
    case 'OK':
      return {
        label: 'OK',
        box: 'border-emerald-500/45 bg-emerald-500/12 text-emerald-300',
        text: 'text-emerald-400',
        dot: 'bg-emerald-400',
        Icon: CheckCircle2,
      };
    case 'DEFECT':
      return {
        label: 'DEFECT',
        box: 'border-red-500/50 bg-red-500/12 text-red-300',
        text: 'text-red-400',
        dot: 'bg-red-400',
        Icon: XCircle,
      };
    case 'NEEDS_REVIEW':
      return {
        label: 'NEEDS_REVIEW',
        box: 'border-amber-500/45 bg-amber-500/12 text-amber-300',
        text: 'text-amber-400',
        dot: 'bg-amber-400',
        Icon: AlertTriangle,
      };
    case 'PROCESSING':
      return {
        label: 'PROCESSING',
        box: 'border-cyan-500/45 bg-cyan-500/12 text-cyan-300',
        text: 'text-cyan-300',
        dot: 'bg-cyan-400',
        Icon: Loader2,
      };
    case 'ERROR':
      return {
        label: 'ERROR',
        box: 'border-red-500/50 bg-red-500/15 text-red-200',
        text: 'text-red-400',
        dot: 'bg-red-400',
        Icon: ShieldAlert,
      };
    default:
      return {
        label: 'STANDBY',
        box: 'border-[#253554] bg-[#0A101D] text-slate-400',
        text: 'text-slate-400',
        dot: 'bg-slate-500',
        Icon: Camera,
      };
  }
}
