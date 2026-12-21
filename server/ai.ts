import crypto from 'crypto';
import { config } from './config';
import { analyzeBatteryWithGroq, getGroqVisionServiceStatus } from './groqVision';

export interface AiModelStatus {
  loaded: boolean;
  status: 'ready' | 'not_configured' | 'model_not_found' | 'error';
  label: string;
  detail: string;
  backend: string | null;
  active_model_version: string | null;
  onnx_runtime_available: boolean;
  ultralytics_available: boolean;
  weights_on_disk: boolean;
  groq_configured?: boolean;
  groq_accessible?: boolean;
}

export interface RemoteDetectionItem {
  class_id: number;
  class_name: string;
  confidence: number;
  bbox_xyxy: [number, number, number, number];
  is_localized?: boolean;
  location?: string | null;
  explanation?: string | null;
  severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
  orientation_deg?: number;
  expected_angle_deg?: number;
  angle_error_deg?: number;
  verification_status: string;
}

export interface RemoteInferenceData {
  model_version: string;
  inference_ms: number;
  aruco_markers_detected: number;
  homography_calibrated: boolean;
  overall_status: 'PASS' | 'FAIL' | 'HOLD';
  polarity_status: string;
  orientation_summary: string;
  image_quality?: 'GOOD' | 'POOR';
  recommendations?: string[];
  detected_components?: string[];
  human_review_required?: boolean;
  human_review_reason?: string;
  detections: RemoteDetectionItem[];
}

export type ForwardInferenceResult =
  | { ok: true; data: RemoteInferenceData }
  | { ok: false; status: number; detail: string; ai_model_status: string; ai_model_label: string };

/**
 * Synchronous lightweight status helper reflecting server-side Groq Vision API configuration.
 * Use getEffectiveAiStatus() for live verified Groq API connectivity checks.
 */
export function getAiModelStatus(): AiModelStatus {
  const groqKeyPresent = Boolean((process.env.GROQ_API_KEY || config.groqApiKey || '').trim());
  if (!groqKeyPresent) {
    return {
      loaded: false,
      status: 'not_configured',
      label: 'GROQ API KEY MISSING',
      detail: 'GROQ_API_KEY is not configured in server environment secrets.',
      backend: 'groq_vision',
      active_model_version: null,
      onnx_runtime_available: false,
      ultralytics_available: false,
      weights_on_disk: false,
      groq_configured: false,
      groq_accessible: false,
    };
  }
  return {
    loaded: true,
    status: 'ready',
    label: 'GROQ VISION READY',
    detail: 'All image upload, live camera, and guest scans route through Node.js → Groq Vision API.',
    backend: 'groq_vision',
    active_model_version: (process.env.GROQ_VISION_MODEL || config.groqVisionModel || '').trim() || 'auto-verified',
    onnx_runtime_available: false,
    ultralytics_available: false,
    weights_on_disk: false,
    groq_configured: true,
    groq_accessible: undefined,
  };
}

/**
 * Real live check against Groq Vision official models endpoint (cached 30s to protect rate limits).
 */
export async function getEffectiveAiStatus(): Promise<AiModelStatus> {
  const groq = await getGroqVisionServiceStatus(true);
  if (!groq.configured) {
    return {
      loaded: false,
      status: 'not_configured',
      label: 'GROQ API KEY MISSING',
      detail: groq.detail,
      backend: 'groq_vision',
      active_model_version: null,
      onnx_runtime_available: false,
      ultralytics_available: false,
      weights_on_disk: false,
      groq_configured: false,
      groq_accessible: false,
    };
  }
  if (!groq.accessible || !groq.selected_model) {
    return {
      loaded: false,
      status: 'error',
      label: 'GROQ VISION ERROR',
      detail: groq.detail,
      backend: 'groq_vision',
      active_model_version: null,
      onnx_runtime_available: false,
      ultralytics_available: false,
      weights_on_disk: false,
      groq_configured: true,
      groq_accessible: false,
    };
  }
  return {
    loaded: true,
    status: 'ready',
    label: 'GROQ VISION READY',
    detail: groq.detail,
    backend: 'groq_vision',
    active_model_version: groq.selected_model,
    onnx_runtime_available: false,
    ultralytics_available: false,
    weights_on_disk: false,
    groq_configured: true,
    groq_accessible: true,
  };
}

/**
 * Unified backend AI inference path used by /api/public/scan, /api/user/scan, and /api/inspection/image.
 * Executes real Groq Vision API analysis through the Node.js backend — zero simulated results.
 */
export async function forwardImageToInferenceService(params: {
  fileBuffer: Buffer;
  filename: string;
  mimetype: string;
  batterySerial?: string;
  stationCode?: string;
  sopStepNumber?: number;
}): Promise<ForwardInferenceResult> {
  const analysisId = `GVA-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const outcome = await analyzeBatteryWithGroq({
    imageBuffer: params.fileBuffer,
    contentType: params.mimetype,
    batterySerial: params.batterySerial || null,
    stationCode: params.stationCode || null,
    sopStepNumber: params.sopStepNumber ?? null,
    analysisId,
  });

  if (!outcome.ok) {
    return {
      ok: false,
      status: outcome.status,
      detail: outcome.detail,
      ai_model_status: outcome.status === 503 ? 'not_configured' : 'error',
      ai_model_label: 'GROQ VISION ERROR',
    };
  }

  const a = outcome.result;
  const overallStatus: 'PASS' | 'FAIL' | 'HOLD' =
    a.inspection_status === 'POTENTIALLY_OK'
      ? 'PASS'
      : a.inspection_status === 'DEFECT_SUSPECTED'
        ? 'FAIL'
        : 'HOLD';

  const detections: RemoteDetectionItem[] = a.detected_defects.map((defect, idx) => {
    const localized = Array.isArray(defect.bbox_xyxy) && defect.bbox_xyxy.length === 4;
    return {
      class_id: idx,
      class_name: defect.name,
      confidence: typeof a.confidence === 'number' ? Math.max(0, Math.min(1, a.confidence)) : 0,
      bbox_xyxy: localized ? defect.bbox_xyxy! : [0, 0, 1, 1],
      is_localized: localized,
      location: defect.location || 'Not localized',
      explanation: defect.explanation || null,
      severity: defect.severity,
      verification_status:
        defect.severity === 'HIGH'
          ? 'DEFECT_HIGH'
          : defect.severity === 'MEDIUM'
            ? 'DEFECT_MEDIUM'
            : defect.severity === 'LOW'
              ? 'LOW_CONFIDENCE'
              : 'NEEDS_REVIEW',
    };
  });

  return {
    ok: true,
    data: {
      model_version: a.model,
      inference_ms: typeof a.inference_ms === 'number' ? a.inference_ms : 0,
      aruco_markers_detected: 0,
      homography_calibrated: false,
      overall_status: overallStatus,
      polarity_status: `Image Quality: ${a.image_quality}`,
      orientation_summary: a.inspection_summary,
      image_quality: a.image_quality,
      recommendations: a.recommendations,
      detected_components: a.detected_components,
      human_review_required: a.human_review_required,
      human_review_reason: a.human_review_reason,
      detections,
    },
  };
}
