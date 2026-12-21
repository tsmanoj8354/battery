import React, { useMemo, useState } from 'react';
import type { GroqBoundingBox, GroqComponentStatus } from '../types/battguard';
import { computeContainedMediaRect } from '../utils/cameraMetrics';

export interface OverlayDetectionItem {
  key: string;
  name: string;
  confidence: number | null; // 0..1 or null if not honestly provided
  status: GroqComponentStatus;
  bounding_box: GroqBoundingBox | null;
  defect_description?: string | null;
}

interface VisualDetectionOverlayProps {
  items: OverlayDetectionItem[];
  containerWidth: number;
  containerHeight: number;
  mediaWidth: number;
  mediaHeight: number;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  showLabels?: boolean;
}

export function isValidNormalizedBox(box: GroqBoundingBox | null | undefined): box is GroqBoundingBox {
  if (!box) return false;
  const { x, y, width, height } = box;
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return false;
  if (width < 0.02 || height < 0.02 || width > 1 || height > 1) return false;
  if (x < 0 || y < 0 || x >= 1 || y >= 1) return false;
  // Never display degenerate full-frame fallback boxes
  if (width > 0.96 && height > 0.96) return false;
  return true;
}

function statusPalette(status: GroqComponentStatus) {
  if (status === 'OK') {
    return {
      border: '#10B981',
      fill: 'rgba(16, 185, 129, 0.12)',
      fillActive: 'rgba(16, 185, 129, 0.25)',
      badgeBg: 'rgba(6, 78, 59, 0.94)',
      badgeText: '#A7F3D0',
      badgeBorder: 'rgba(16, 185, 129, 0.85)',
    };
  }
  if (status === 'DEFECT') {
    return {
      border: '#EF4444',
      fill: 'rgba(239, 68, 68, 0.15)',
      fillActive: 'rgba(239, 68, 68, 0.28)',
      badgeBg: 'rgba(127, 29, 29, 0.95)',
      badgeText: '#FECACA',
      badgeBorder: 'rgba(239, 68, 68, 0.9)',
    };
  }
  return {
    border: '#F59E0B',
    fill: 'rgba(245, 158, 11, 0.13)',
    fillActive: 'rgba(245, 158, 11, 0.26)',
    badgeBg: 'rgba(120, 53, 15, 0.95)',
    badgeText: '#FDE68A',
    badgeBorder: 'rgba(245, 158, 11, 0.9)',
  };
}

/**
 * Renders the source image with all valid normalized bounding boxes and labels onto
 * an offscreen canvas and exports a crisp PNG Blob for direct operator download.
 */
export async function renderAnnotatedImageToPngBlob(
  imageSrc: string,
  items: OverlayDetectionItem[],
  showLabels = true
): Promise<Blob | null> {
  return new Promise((resolve) => {
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = img.naturalWidth || 1280;
        const h = img.naturalHeight || 720;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);

        const valid = items.filter((item) => isValidNormalizedBox(item.bounding_box));
        const scale = Math.max(1, Math.min(w, h) / 680);
        const fontSize = Math.round(12 * scale);
        ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;

        for (const item of valid) {
          const b = item.bounding_box!;
          const palette = statusPalette(item.status);
          const bx = Math.max(0, Math.min(1, b.x)) * w;
          const by = Math.max(0, Math.min(1, b.y)) * h;
          const bw = Math.max(0.02, Math.min(1 - Math.max(0, b.x), b.width)) * w;
          const bh = Math.max(0.02, Math.min(1 - Math.max(0, b.y), b.height)) * h;

          ctx.fillStyle = palette.fill;
          ctx.fillRect(bx, by, bw, bh);

          ctx.strokeStyle = palette.border;
          ctx.lineWidth = Math.max(2, Math.round(2.5 * scale));
          ctx.strokeRect(bx, by, bw, bh);

          if (showLabels) {
            const confText =
              typeof item.confidence === 'number' && Number.isFinite(item.confidence)
                ? `${(Math.max(0, Math.min(1, item.confidence)) * 100).toFixed(1)}%`
                : 'N/A';
            const label = `${item.name} | ${confText} | ${item.status}`;
            const padX = Math.round(6 * scale);
            const boxH = Math.round(fontSize + 8 * scale);
            const textW = ctx.measureText(label).width;
            const labelW = Math.min(w - 8, textW + padX * 2);
            const lx = Math.max(4, Math.min(bx, w - labelW - 4));
            const ly = by > boxH + 4 ? by - boxH - 2 : by + 4;

            ctx.fillStyle = palette.badgeBg;
            ctx.fillRect(lx, ly, labelW, boxH);
            ctx.strokeStyle = palette.badgeBorder;
            ctx.lineWidth = Math.max(1, Math.round(1 * scale));
            ctx.strokeRect(lx, ly, labelW, boxH);

            ctx.fillStyle = palette.badgeText;
            ctx.textBaseline = 'middle';
            ctx.fillText(label, lx + padX, ly + boxH / 2, labelW - padX * 2);
          }
        }

        canvas.toBlob((blob) => resolve(blob), 'image/png', 0.95);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = imageSrc;
  });
}

/**
 * Aspect-ratio-accurate bounding box overlay aligned strictly to the rendered
 * `object-contain` media rectangle, with interactive hover card & selection ring.
 */
export const VisualDetectionOverlay: React.FC<VisualDetectionOverlayProps> = ({
  items,
  containerWidth,
  containerHeight,
  mediaWidth,
  mediaHeight,
  selectedKey,
  onSelect,
  showLabels = true,
}) => {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const mediaRect = useMemo(
    () => computeContainedMediaRect(containerWidth, containerHeight, mediaWidth, mediaHeight),
    [containerWidth, containerHeight, mediaWidth, mediaHeight]
  );

  const validItems = useMemo(
    () => items.filter((item) => isValidNormalizedBox(item.bounding_box)),
    [items]
  );

  if (validItems.length === 0 || mediaRect.width <= 0 || mediaRect.height <= 0) {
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
      aria-label="AI component detection overlay"
    >
      {validItems.map((item) => {
        const box = item.bounding_box!;
        const palette = statusPalette(item.status);
        const clampedX = Math.max(0, Math.min(1, box.x));
        const clampedY = Math.max(0, Math.min(1, box.y));
        const clampedW = Math.max(0.02, Math.min(1 - clampedX, box.width));
        const clampedH = Math.max(0.02, Math.min(1 - clampedY, box.height));
        const isSelected = selectedKey === item.key;
        const isHovered = hoveredKey === item.key;
        const isActive = isSelected || isHovered;
        const isDimmed = (selectedKey !== null || hoveredKey !== null) && !isActive;

        const confText =
          typeof item.confidence === 'number' && Number.isFinite(item.confidence)
            ? `${(Math.max(0, Math.min(1, item.confidence)) * 100).toFixed(1)}%`
            : 'N/A';

        const flipLabelBelow = clampedY < 0.085;
        const alignRight = clampedX > 0.62;
        const tooltipAbove = clampedY > 0.28;

        return (
          <button
            key={item.key}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(isSelected ? null : item.key);
            }}
            onMouseEnter={() => {
              setHoveredKey(item.key);
              onSelect(item.key);
            }}
            onMouseLeave={() => {
              setHoveredKey((prev) => (prev === item.key ? null : prev));
              if (selectedKey === item.key) onSelect(null);
            }}
            style={{
              left: `${clampedX * 100}%`,
              top: `${clampedY * 100}%`,
              width: `${clampedW * 100}%`,
              height: `${clampedH * 100}%`,
              borderColor: palette.border,
              backgroundColor: isActive ? palette.fillActive : palette.fill,
              opacity: isDimmed ? 0.35 : 1,
              zIndex: isActive ? 40 : item.status === 'DEFECT' ? 20 : 10,
              boxShadow: isActive ? `0 0 0 1px ${palette.border}, 0 0 22px ${palette.fillActive}` : 'none',
            }}
            className="pointer-events-auto absolute border-2 rounded-[2px] text-left cursor-pointer transition-opacity duration-150 focus:outline-none focus:ring-2 focus:ring-cyan-400"
          >
            {/* Corner bracket reticles */}
            <span
              className="pointer-events-none absolute -top-[2px] -left-[2px] w-2.5 h-2.5 border-t-[3px] border-l-[3px]"
              style={{ borderColor: palette.border }}
            />
            <span
              className="pointer-events-none absolute -top-[2px] -right-[2px] w-2.5 h-2.5 border-t-[3px] border-r-[3px]"
              style={{ borderColor: palette.border }}
            />
            <span
              className="pointer-events-none absolute -bottom-[2px] -left-[2px] w-2.5 h-2.5 border-b-[3px] border-l-[3px]"
              style={{ borderColor: palette.border }}
            />
            <span
              className="pointer-events-none absolute -bottom-[2px] -right-[2px] w-2.5 h-2.5 border-b-[3px] border-r-[3px]"
              style={{ borderColor: palette.border }}
            />

            {showLabels && (
              <span
                style={{
                  backgroundColor: palette.badgeBg,
                  color: palette.badgeText,
                  borderColor: palette.badgeBorder,
                }}
                className={`pointer-events-none absolute px-1.5 py-0.5 text-[10px] leading-tight font-mono font-semibold whitespace-nowrap border rounded-[2px] backdrop-blur-sm max-w-[260px] truncate ${
                  flipLabelBelow ? 'top-1' : '-top-[22px]'
                } ${alignRight ? 'right-0' : 'left-0'}`}
              >
                {item.name} | {confText} | {item.status}
              </span>
            )}

            {/* Hover inspection tooltip card */}
            {isHovered && (
              <div
                className={`pointer-events-none absolute z-50 w-56 p-2.5 rounded-md bg-[#070B14]/95 border border-[#2C3E63] shadow-2xl text-left backdrop-blur-md ${
                  tooltipAbove ? 'bottom-full mb-2' : 'top-full mt-2'
                } ${alignRight ? 'right-0' : 'left-0'}`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-slate-100 truncate">{item.name}</span>
                  <span className="font-mono font-semibold shrink-0" style={{ color: palette.border }}>
                    {item.status}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400">
                  <span>Confidence: {confText}</span>
                  <span>
                    ({(clampedX * 100).toFixed(0)}%, {(clampedY * 100).toFixed(0)}%)
                  </span>
                </div>
                {item.defect_description && (
                  <p className="mt-1.5 text-[11px] text-slate-300 leading-snug border-t border-[#1E2B45] pt-1.5">
                    {item.defect_description}
                  </p>
                )}
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
};
