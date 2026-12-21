import { config } from './config';

export type GroqInspectionStatus = 'POTENTIALLY_OK' | 'DEFECT_SUSPECTED' | 'NEEDS_REVIEW';
export type GroqDefectSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
export type GroqImageQuality = 'GOOD' | 'POOR';

export interface GroqDetectedDefect {
  name: string;
  location: string;
  explanation: string;
  severity: GroqDefectSeverity;
}

export interface GroqBatteryAnalysisResult {
  analysis_id: string;
  provider: 'groq';
  model: string;
  verified_models: string[];
  analyzed_at: string;
  battery_serial: string | null;
  inspection_status: GroqInspectionStatus;
  inspection_summary: string;
  detected_components: string[];
  detected_defects: GroqDetectedDefect[];
  recommendations: string[];
  confidence: number | null;
  image_quality: GroqImageQuality;
  human_review_required: boolean;
  human_review_reason: string;
  inference_ms?: number;
}

export interface GroqVisionServiceStatus {
  configured: boolean;
  provider: 'groq';
  api_endpoint: string;
  models_endpoint: string;
  accessible: boolean;
  selected_model: string | null;
  available_vision_models: string[];
  all_active_models?: string[];
  detail: string;
}

const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

const PREFERRED_VISION_MODEL_ORDER = [
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'qwen/qwen3.8-27b',
  'llama-3.2-90b-vision-preview',
  'llama-3.2-11b-vision-preview',
];

function getGroqApiKey(): string {
  return (process.env.GROQ_API_KEY || config.groqApiKey || '').trim();
}

function isVisionCapableGroqModelId(modelId: string): boolean {
  const id = modelId.toLowerCase();
  // Exclude audio, speech, TTS, embeddings, safety guard, and non-vision utility models
  if (/(whisper|tts|orpheus|guard|safeguard|embed|rerank|playai|compound)/i.test(id)) {
    return false;
  }
  return /(llama-4-scout|llama-4-maverick|-vision|vision-preview|-vl\b|pixtral|qwen.*vl|qwen3\.8)/i.test(id);
}

interface GroqModelEntry {
  id: string;
  active?: boolean;
  owned_by?: string;
}

interface GroqModelsCache {
  expiresAt: number;
  value: {
    ok: boolean;
    status: number;
    models: string[];
    allActiveModels: string[];
    selectedModel: string | null;
    error: string | null;
  };
}

let cachedModelsListing: GroqModelsCache | null = null;
const GROQ_MODELS_CACHE_TTL_MS = 30_000;

export async function fetchVerifiedGroqVisionModels(forceRefresh = false): Promise<{
  ok: boolean;
  status: number;
  models: string[];
  allActiveModels: string[];
  selectedModel: string | null;
  error: string | null;
}> {
  if (!forceRefresh && cachedModelsListing && cachedModelsListing.expiresAt > Date.now()) {
    return cachedModelsListing.value;
  }
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      models: [],
      allActiveModels: [],
      selectedModel: null,
      error: 'GROQ_API_KEY is not configured in server environment secrets.',
    };
  }

  let res: Response;
  try {
    res = await fetch(GROQ_MODELS_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return {
      ok: false,
      status: 503,
      models: [],
      allActiveModels: [],
      selectedModel: null,
      error: 'Unable to reach Groq official model listing API.',
    };
  }

  let payload: { data?: GroqModelEntry[]; error?: { message?: string } } = {};
  try {
    payload = (await res.json()) as { data?: GroqModelEntry[]; error?: { message?: string } };
  } catch {
    payload = {};
  }

  if (!res.ok) {
    const apiErr = payload.error?.message || `Groq API returned HTTP ${res.status}.`;
    const status = res.status === 401 || res.status === 403 ? 502 : res.status === 429 ? 429 : 502;
    return {
      ok: false,
      status,
      models: [],
      allActiveModels: [],
      selectedModel: null,
      error:
        res.status === 401
          ? 'Groq API rejected GROQ_API_KEY (invalid or revoked credential).'
          : `Failed to verify Groq models: ${apiErr}`,
    };
  }

  const activeEntries = Array.isArray(payload.data)
    ? payload.data.filter((m) => typeof m?.id === 'string' && m.active !== false)
    : [];
  const allActiveModels = activeEntries.map((m) => m.id).sort();
  const visionIds = allActiveModels.filter(isVisionCapableGroqModelId);

  if (visionIds.length === 0) {
    return {
      ok: false,
      status: 503,
      models: [],
      allActiveModels,
      selectedModel: null,
      error: `No image-capable Groq vision models matched in account model listing (${allActiveModels.length} active models found).`,
    };
  }

  const requestedOverride = (process.env.GROQ_VISION_MODEL || config.groqVisionModel || '').trim();
  const ordered: string[] = [];
  if (requestedOverride && visionIds.includes(requestedOverride)) {
    ordered.push(requestedOverride);
  }
  for (const preferred of PREFERRED_VISION_MODEL_ORDER) {
    if (visionIds.includes(preferred) && !ordered.includes(preferred)) {
      ordered.push(preferred);
    }
  }
  for (const remaining of visionIds) {
    if (!ordered.includes(remaining)) ordered.push(remaining);
  }

  const result = {
    ok: true,
    status: 200,
    models: ordered,
    allActiveModels,
    selectedModel: ordered[0] ?? null,
    error: null,
  };
  cachedModelsListing = { expiresAt: Date.now() + GROQ_MODELS_CACHE_TTL_MS, value: result };
  return result;
}

export async function getGroqVisionServiceStatus(probeLive = true): Promise<GroqVisionServiceStatus> {
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    return {
      configured: false,
      provider: 'groq',
      api_endpoint: GROQ_CHAT_URL,
      models_endpoint: GROQ_MODELS_URL,
      accessible: false,
      selected_model: null,
      available_vision_models: [],
      detail: 'GROQ_API_KEY secret is not set on the server.',
    };
  }

  if (!probeLive) {
    return {
      configured: true,
      provider: 'groq',
      api_endpoint: GROQ_CHAT_URL,
      models_endpoint: GROQ_MODELS_URL,
      accessible: true,
      selected_model: null,
      available_vision_models: [],
      detail: 'GROQ_API_KEY is present on the server.',
    };
  }

  const listing = await fetchVerifiedGroqVisionModels();
  const requestedOverride = (process.env.GROQ_VISION_MODEL || config.groqVisionModel || '').trim();
  const overrideMismatch =
    listing.ok && requestedOverride && !listing.models.includes(requestedOverride)
      ? ` (configured GROQ_VISION_MODEL "${requestedOverride}" was not in accessible vision models)`
      : '';
  return {
    configured: true,
    provider: 'groq',
    api_endpoint: GROQ_CHAT_URL,
    models_endpoint: GROQ_MODELS_URL,
    accessible: listing.ok,
    selected_model: listing.selectedModel,
    available_vision_models: listing.models,
    all_active_models: listing.allActiveModels,
    detail: listing.ok
      ? `Verified ${listing.models.length} accessible Groq vision model(s); active: ${listing.selectedModel}${overrideMismatch}.`
      : listing.error || 'Unable to verify Groq vision models.',
  };
}

const BATTERY_INSPECTION_SYSTEM_PROMPT = `You are a meticulous quality assurance vision inspector for Smart Battery Assembly Guardian.
Analyze ONLY what is visibly observable in the uploaded photograph.

Inspect carefully for:
1. Positive terminal damage
2. Negative terminal damage
3. Corrosion and rust
4. Cracks and physical deformation
5. Missing visible components
6. Incorrect terminal orientation
7. Loose or disconnected connectors
8. Insulation damage
9. Abnormal assembly
10. Visible manufacturing defects

Strict honesty rules:
- NEVER invent, guess, or exaggerate defects that are not clearly visible.
- NEVER identify hidden, occluded, backlit, or internal components as missing.
- If the image is blurry, poorly lit, obstructed, heavily cropped, or does not clearly show a battery/assembly, set "inspection_status": "NEEDS_REVIEW", set "image_quality": "POOR" (or "GOOD" if sharp but off-subject), and set "human_review_required": true.
- Set "confidence" to null unless you can justify a meaningful calibrated confidence score (0.0 to 1.0); never invent arbitrary percentages.

Respond strictly with a single valid JSON object matching this exact schema:
{
  "inspection_status": "POTENTIALLY_OK" | "DEFECT_SUSPECTED" | "NEEDS_REVIEW",
  "inspection_summary": "concise factual description of what is visible in the battery assembly photo",
  "detected_components": ["list of visually identified parts/components"],
  "detected_defects": [
    {
      "name": "short defect label",
      "location": "where in the image (e.g. top-right positive terminal, lower casing seam, or 'Not localized')",
      "explanation": "factual visual explanation",
      "severity": "LOW" | "MEDIUM" | "HIGH" | "UNKNOWN"
    }
  ],
  "recommendations": ["practical inspection / operator next steps"],
  "confidence": null,
  "image_quality": "GOOD" | "POOR",
  "human_review_required": true,
  "human_review_reason": "clear explanation of whether human inspection is required and why"
}`;

function extractJsonObject(rawText: string): Record<string, unknown> {
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const assertPlainObj = (val: unknown): Record<string, unknown> => {
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      throw new Error('Groq vision response JSON must be an object.');
    }
    return val as Record<string, unknown>;
  };

  try {
    return assertPlainObj(JSON.parse(cleaned));
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return assertPlainObj(JSON.parse(cleaned.slice(start, end + 1)));
    }
    throw new Error('Groq vision response did not contain valid structured JSON.');
  }
}

function normalizeAnalysisPayload(
  raw: Record<string, unknown>,
  model: string,
  verifiedModels: string[],
  batterySerial: string | null,
  analysisId: string
): Omit<GroqBatteryAnalysisResult, 'analyzed_at'> {
  const rawStatus = String(raw.inspection_status || 'NEEDS_REVIEW').trim().toUpperCase();
  let status: GroqInspectionStatus =
    rawStatus === 'POTENTIALLY_OK' || rawStatus === 'DEFECT_SUSPECTED' || rawStatus === 'NEEDS_REVIEW'
      ? rawStatus
      : 'NEEDS_REVIEW';

  const rawQuality = String(raw.image_quality || 'GOOD').trim().toUpperCase();
  const imageQuality: GroqImageQuality = rawQuality === 'POOR' ? 'POOR' : 'GOOD';

  const detectedComponents = Array.isArray(raw.detected_components)
    ? raw.detected_components.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 25)
    : [];

  const detectedDefects: GroqDetectedDefect[] = Array.isArray(raw.detected_defects)
    ? raw.detected_defects
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        .map((d) => {
          const sevRaw = String(d.severity || 'UNKNOWN').trim().toUpperCase();
          const severity: GroqDefectSeverity =
            sevRaw === 'LOW' || sevRaw === 'MEDIUM' || sevRaw === 'HIGH' || sevRaw === 'UNKNOWN'
              ? sevRaw
              : 'UNKNOWN';
          return {
            name: String(d.name || 'Suspected visual anomaly').trim().slice(0, 120),
            location: String(d.location || 'Not localized').trim().slice(0, 140),
            explanation: String(d.explanation || 'Visual anomaly observed during inspection.').trim().slice(0, 500),
            severity,
          };
        })
        .slice(0, 20)
    : [];

  const recommendations = Array.isArray(raw.recommendations)
    ? raw.recommendations.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 15)
    : [];

  let confidence: number | null = null;
  if (typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)) {
    if (raw.confidence >= 0 && raw.confidence <= 1) {
      confidence = Number(raw.confidence.toFixed(4));
    } else if (raw.confidence > 1 && raw.confidence <= 100) {
      confidence = Number((raw.confidence / 100).toFixed(4));
    }
  }

  // Enforce conservative inspection safety invariants
  if (detectedDefects.length > 0 && status === 'POTENTIALLY_OK') {
    status = 'DEFECT_SUSPECTED';
  }
  if (imageQuality === 'POOR' && status === 'POTENTIALLY_OK') {
    status = 'NEEDS_REVIEW';
  }

  const humanReviewRequired =
    status !== 'POTENTIALLY_OK' || Boolean(raw.human_review_required);

  const summary =
    String(raw.inspection_summary || '').trim().slice(0, 1000) ||
    'Visual review completed. Refer to component observations and human review guidance.';

  const humanReviewReason =
    String(raw.human_review_reason || '').trim().slice(0, 500) ||
    (status === 'DEFECT_SUSPECTED'
      ? 'Visual anomalies or defects were suspected; physical human verification is required before clearance.'
      : status === 'NEEDS_REVIEW'
        ? 'Image clarity or subject visibility requires a human technician to inspect the battery assembly directly.'
        : 'Automated visual screening found no obvious defects, though standard operator verification remains advisable.');

  if (recommendations.length === 0) {
    recommendations.push(
      humanReviewRequired
        ? 'Perform a hands-on visual and electrical check of the flagged assembly area before advancing.'
        : 'Proceed with standard station sign-off and physical polarity/torque check.'
    );
  }

  return {
    analysis_id: analysisId,
    provider: 'groq',
    model,
    verified_models: verifiedModels,
    battery_serial: batterySerial,
    inspection_status: status,
    inspection_summary: summary,
    detected_components: detectedComponents,
    detected_defects: detectedDefects,
    recommendations,
    confidence,
    image_quality: imageQuality,
    human_review_required: humanReviewRequired,
    human_review_reason: humanReviewReason,
  };
}

export async function analyzeBatteryWithGroq(params: {
  imageBuffer: Buffer;
  contentType: string;
  batterySerial?: string | null;
  analysisId: string;
}): Promise<
  | { ok: true; result: GroqBatteryAnalysisResult }
  | { ok: false; status: number; detail: string }
> {
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      detail: 'GROQ_API_KEY is not configured in server environment secrets.',
    };
  }

  const listing = await fetchVerifiedGroqVisionModels();
  if (!listing.ok || listing.models.length === 0) {
    return {
      ok: false,
      status: listing.status,
      detail: listing.error || 'No verified Groq vision model is accessible to this account.',
    };
  }

  if (!params.imageBuffer || params.imageBuffer.length === 0) {
    return {
      ok: false,
      status: 400,
      detail: 'Image payload is empty.',
    };
  }
  const normalizedMime = params.contentType === 'image/jpg' ? 'image/jpeg' : params.contentType.toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(normalizedMime)) {
    return {
      ok: false,
      status: 400,
      detail: 'Unsupported image MIME type for Groq Vision analysis. Allowed: JPEG, PNG, WebP.',
    };
  }

  const base64 = params.imageBuffer.toString('base64');
  const dataUri = `data:${normalizedMime};base64,${base64}`;
  const serialContext = params.batterySerial ? `Battery Serial / Unit ID: ${params.batterySerial}. ` : '';

  let lastErrorDetail = 'Groq Vision API request failed.';
  let lastStatus = 502;

  for (const modelId of listing.models.slice(0, 3)) {
    const reqStartedAt = Date.now();
    let res: Response;
    try {
      res = await fetch(GROQ_CHAT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelId,
          temperature: 0.1,
          max_completion_tokens: 1400,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content: BATTERY_INSPECTION_SYSTEM_PROMPT,
            },
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `${serialContext}Inspect this battery assembly photograph for visible defects, terminal damage, corrosion, deformation, missing visible components, orientation errors, loose connectors, or insulation damage. Return strict JSON.`,
                },
                {
                  type: 'image_url',
                  image_url: { url: dataUri },
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(45000),
      });
    } catch (err) {
      lastStatus = 504;
      const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      lastErrorDetail = isTimeout
        ? `Groq Vision API timed out after 45s using model ${modelId}.`
        : 'Lost connection while contacting Groq Vision API.';
      continue;
    }

    let body: {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string; code?: string; type?: string };
    } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      body = {};
    }

    if (!res.ok) {
      const msg = body.error?.message || `Groq API returned HTTP ${res.status}.`;
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: 502,
          detail: 'Groq API authentication failed. Verify GROQ_API_KEY permissions and validity.',
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          detail: `Groq API rate limit reached: ${msg}`,
        };
      }
      lastStatus = res.status >= 400 && res.status < 500 ? 400 : 502;
      lastErrorDetail = `Groq model ${modelId} rejected request: ${msg}`;
      // Try next accessible verified vision model if image/model compatibility error occurred
      if (/model|vision|image|decommissioned|unsupported|not found/i.test(msg)) {
        continue;
      }
      return { ok: false, status: lastStatus, detail: lastErrorDetail };
    }

    const content = body.choices?.[0]?.message?.content;
    if (!content) {
      lastStatus = 502;
      lastErrorDetail = `Groq model ${modelId} returned an empty response.`;
      continue;
    }

    try {
      const parsed = extractJsonObject(content);
      const normalized = normalizeAnalysisPayload(
        parsed,
        modelId,
        listing.models,
        params.batterySerial ?? null,
        params.analysisId
      );
      return {
        ok: true,
        result: {
          ...normalized,
          analyzed_at: new Date().toISOString(),
          inference_ms: Date.now() - reqStartedAt,
        },
      };
    } catch (err) {
      lastStatus = 502;
      lastErrorDetail = err instanceof Error ? err.message : 'Unable to parse Groq Vision JSON response.';
    }
  }

  return {
    ok: false,
    status: lastStatus,
    detail: lastErrorDetail,
  };
}
