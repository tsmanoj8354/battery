export interface FrameQualityMetrics {
  brightness: number; // 0..255 mean luma
  sharpness: number; // Laplacian variance proxy (higher = sharper)
  contrast: number; // luma standard deviation
  motionDelta: number; // 0..100 % average pixel change vs previous sample
  lightingLabel: 'Too Dark' | 'Low' | 'Good' | 'Overexposed';
  focusLabel: 'Blurry' | 'Soft' | 'Sharp';
  isAcceptable: boolean;
  issueHint: string | null;
}

export interface ContainedMediaRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const SAMPLE_W = 160;
const SAMPLE_H = 90;

/**
 * Computes real-time frame lighting, sharpness (Laplacian variance), contrast,
 * and motion delta purely in the browser without calling any backend API.
 */
export function analyzeFrameQuality(
  video: HTMLVideoElement,
  sampleCanvas: HTMLCanvasElement,
  previousLuma: Uint8Array | null
): { metrics: FrameQualityMetrics; luma: Uint8Array } | null {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }
  sampleCanvas.width = SAMPLE_W;
  sampleCanvas.height = SAMPLE_H;
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
  let imageData: ImageData;
  try {
    imageData = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H);
  } catch {
    return null;
  }

  const data = imageData.data;
  const count = SAMPLE_W * SAMPLE_H;
  const luma = new Uint8Array(count);

  let sum = 0;
  let sumSq = 0;
  let diffSum = 0;
  const comparePrev = previousLuma && previousLuma.length === count;

  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const y = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    luma[i] = y;
    sum += y;
    sumSq += y * y;
    if (comparePrev) {
      diffSum += Math.abs(y - previousLuma[i]);
    }
  }

  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);
  const contrast = Math.sqrt(variance);
  const motionDelta = comparePrev ? (diffSum / count / 255) * 100 : 100;

  // Discrete 4-neighbor Laplacian variance for focus/blur estimation
  let lapSum = 0;
  let lapSumSq = 0;
  let lapCount = 0;
  for (let r = 1; r < SAMPLE_H - 1; r++) {
    const row = r * SAMPLE_W;
    for (let c = 1; c < SAMPLE_W - 1; c++) {
      const idx = row + c;
      const lap =
        luma[idx - SAMPLE_W] +
        luma[idx + SAMPLE_W] +
        luma[idx - 1] +
        luma[idx + 1] -
        4 * luma[idx];
      lapSum += lap;
      lapSumSq += lap * lap;
      lapCount++;
    }
  }
  const lapMean = lapCount > 0 ? lapSum / lapCount : 0;
  const sharpness = lapCount > 0 ? Math.max(0, lapSumSq / lapCount - lapMean * lapMean) : 0;

  let lightingLabel: FrameQualityMetrics['lightingLabel'] = 'Good';
  if (mean < 38) lightingLabel = 'Too Dark';
  else if (mean < 68) lightingLabel = 'Low';
  else if (mean > 225) lightingLabel = 'Overexposed';

  let focusLabel: FrameQualityMetrics['focusLabel'] = 'Sharp';
  if (sharpness < 45) focusLabel = 'Blurry';
  else if (sharpness < 120) focusLabel = 'Soft';

  let issueHint: string | null = null;
  if (lightingLabel === 'Too Dark') issueHint = 'Frame is too dark — increase station lighting.';
  else if (lightingLabel === 'Overexposed') issueHint = 'Frame is overexposed — reduce direct glare.';
  else if (focusLabel === 'Blurry') issueHint = 'Image appears blurry — hold battery steady or refocus.';

  return {
    metrics: {
      brightness: Math.round(mean),
      sharpness: Math.round(sharpness),
      contrast: Math.round(contrast),
      motionDelta: Number(motionDelta.toFixed(1)),
      lightingLabel,
      focusLabel,
      isAcceptable: lightingLabel !== 'Too Dark' && lightingLabel !== 'Overexposed' && focusLabel !== 'Blurry',
      issueHint,
    },
    luma,
  };
}

/**
 * Safely checks video readiness, caps dimensions to maxWidth to keep payloads crisp
 * and fast under Groq's 4 MB cap, and encodes a JPEG Blob.
 */
export async function captureOptimizedFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  options?: { maxWidth?: number; quality?: number; mirror?: boolean }
): Promise<{ blob: Blob; width: number; height: number } | null> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }
  const maxWidth = options?.maxWidth ?? 1280;
  const quality = options?.quality ?? 0.88;
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  const scale = srcW > maxWidth ? maxWidth / srcW : 1;
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.save();
  if (options?.mirror) {
    ctx.translate(dstW, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0, dstW, dstH);
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', quality)
  );
  if (!blob) return null;
  return { blob, width: dstW, height: dstH };
}

/**
 * Translates browser MediaDevices errors into actionable operator-facing messages.
 */
export function describeCameraError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera permission was denied. Allow camera access in your browser settings and click Retry.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera device was detected. Connect a webcam or upload an image file instead.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently in use by another app or tab. Close other video apps and try again.';
  }
  if (name === 'OverconstrainedError') {
    return 'Selected camera does not support the requested resolution. Switching to default camera may help.';
  }
  if (name === 'SecurityError') {
    return 'Camera access requires a secure HTTPS connection (or localhost).';
  }
  return 'Unable to access camera. Check permissions, device connection, or upload an image instead.';
}

/**
 * Computes the exact rendered rectangle of an `object-contain` video/image inside
 * its container so normalized bounding boxes align accurately without distortion.
 */
export function computeContainedMediaRect(
  containerW: number,
  containerH: number,
  mediaW: number,
  mediaH: number
): ContainedMediaRect {
  if (containerW <= 0 || containerH <= 0 || mediaW <= 0 || mediaH <= 0) {
    return { left: 0, top: 0, width: Math.max(0, containerW), height: Math.max(0, containerH) };
  }
  const containerRatio = containerW / containerH;
  const mediaRatio = mediaW / mediaH;
  if (mediaRatio > containerRatio) {
    const width = containerW;
    const height = containerW / mediaRatio;
    return { left: 0, top: (containerH - height) / 2, width, height };
  }
  const height = containerH;
  const width = containerH * mediaRatio;
  return { left: (containerW - width) / 2, top: 0, width, height };
}

/**
 * Returns true if a normalized bbox represents a real localized sub-region
 * rather than a legacy full-frame [0,0,1,1] fallback.
 */
export function isLocalizedBox(bbox: [number, number, number, number] | null | undefined, flag?: boolean): boolean {
  if (flag === false) return false;
  if (!bbox || bbox.length !== 4) return false;
  const [x1, y1, x2, y2] = bbox;
  if (![x1, y1, x2, y2].every((n) => Number.isFinite(n))) return false;
  const w = x2 - x1;
  const h = y2 - y1;
  if (w < 0.02 || h < 0.02) return false;
  if (w > 0.96 && h > 0.96) return false;
  return true;
}

/**
 * Opens a camera stream with graceful constraint fallback and zero leaked tracks.
 */
export async function openCameraStream(deviceId?: string): Promise<MediaStream> {
  const attempts: MediaTrackConstraints[] = [];
  if (deviceId) {
    attempts.push({ deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } });
    attempts.push({ deviceId: { exact: deviceId } });
  }
  attempts.push({ facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } });
  attempts.push({});

  let lastErr: unknown = null;
  for (const videoConstraint of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: Object.keys(videoConstraint).length > 0 ? videoConstraint : true,
        audio: false,
      });
    } catch (err) {
      lastErr = err;
      const name = err instanceof Error ? err.name : '';
      // Never swallow permission denial or missing hardware with pointless retries
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        throw err;
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        throw err;
      }
    }
  }
  throw lastErr ?? new Error('Unable to open camera stream.');
}
