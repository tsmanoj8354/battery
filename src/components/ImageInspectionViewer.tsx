import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BoxSelect,
  Download,
  Eye,
  Maximize2,
  Minimize2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  renderAnnotatedImageToPngBlob,
  VisualDetectionOverlay,
  type OverlayDetectionItem,
} from './VisualDetectionOverlay';

interface ImageInspectionViewerProps {
  /** URL for static/frozen image mode */
  imageUrl?: string | null;
  imageAlt?: string;
  /** Optional live media element (e.g. webcam <video>) rendered instead of <img> */
  liveSlot?: React.ReactNode;
  mediaWidth: number;
  mediaHeight: number;
  overlayItems: OverlayDetectionItem[];
  selectedKey: string | null;
  onSelectKey: (key: string | null) => void;
  showBoxes?: boolean;
  onToggleBoxes?: () => void;
  showLabels?: boolean;
  onToggleLabels?: () => void;
  /** Optional filename prefix when downloading annotated PNG (imageUrl mode only) */
  downloadFilename?: string | null;
  onImageLoadDims?: (dims: { width: number; height: number }) => void;
  emptySlot?: React.ReactNode;
  topLeftBadge?: React.ReactNode;
  topRightBadge?: React.ReactNode;
  bottomLeftLegend?: React.ReactNode;
  minHeightClass?: string;
  onDragOver?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDragLeave?: (e: React.DragEvent<HTMLDivElement>) => void;
  onDrop?: (e: React.DragEvent<HTMLDivElement>) => void;
  dragActive?: boolean;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.5;

/**
 * Reusable industrial computer-vision viewport supporting zoom (1x–4x), drag pan,
 * fullscreen inspection, box/label toggles, hover inspection tooltips, and
 * pixel-accurate bounding box alignment shared across Live Scan, Upload & Scan,
 * Inspection Details, and Report Previews.
 */
export const ImageInspectionViewer: React.FC<ImageInspectionViewerProps> = ({
  imageUrl,
  imageAlt = 'Battery inspection viewport',
  liveSlot,
  mediaWidth,
  mediaHeight,
  overlayItems,
  selectedKey,
  onSelectKey,
  showBoxes: externalShowBoxes,
  onToggleBoxes,
  showLabels: externalShowLabels,
  onToggleLabels,
  downloadFilename,
  onImageLoadDims,
  emptySlot,
  topLeftBadge,
  topRightBadge,
  bottomLeftLegend,
  minHeightClass = 'aspect-video',
  onDragOver,
  onDragLeave,
  onDrop,
  dragActive = false,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [internalShowBoxes, setInternalShowBoxes] = useState(true);
  const [internalShowLabels, setInternalShowLabels] = useState(true);
  const showBoxes = externalShowBoxes ?? internalShowBoxes;
  const showLabels = externalShowLabels ?? internalShowLabels;

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [exportingPng, setExportingPng] = useState(false);

  const hasMedia = Boolean(imageUrl || liveSlot);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [imageUrl]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setStageSize({ width: rect.width, height: rect.height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasMedia, isFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(document.fullscreenElement === hostRef.current);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleResetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleZoomIn = () => setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))));
  const handleZoomOut = () => {
    setZoom((z) => {
      const next = Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2)));
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleToggleFullscreen = async () => {
    const el = hostRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else if (el.requestFullscreen) {
        await el.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial inside sandboxed iframe
    }
  };

  const handleDownloadAnnotated = async () => {
    if (!imageUrl || exportingPng) return;
    setExportingPng(true);
    try {
      const blob = await renderAnnotatedImageToPngBlob(
        imageUrl,
        showBoxes ? overlayItems : [],
        showLabels
      );
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${downloadFilename || 'battguard-annotated'}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExportingPng(false);
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (zoom <= 1 || e.button !== 0) return;
    dragOriginRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
    setDragging(true);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragging || !dragOriginRef.current) return;
    const dx = e.clientX - dragOriginRef.current.x;
    const dy = e.clientY - dragOriginRef.current.y;
    setPan({
      x: dragOriginRef.current.panX + dx,
      y: dragOriginRef.current.panY + dy,
    });
  };

  const handleMouseUp = () => {
    dragOriginRef.current = null;
    setDragging(false);
  };

  return (
    <div
      ref={hostRef}
      className={`flex flex-col bg-[#060911] ${
        isFullscreen ? 'h-screen w-screen p-3' : 'w-full'
      }`}
    >
      {/* Interactive Stage */}
      <div
        ref={stageRef}
        onClick={() => onSelectKey(null)}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={`relative bg-[#060911] bg-tech-grid overflow-hidden select-none flex items-center justify-center ${
          isFullscreen ? 'flex-1 rounded-md border border-[#1E2B45]' : minHeightClass
        } ${zoom > 1 ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : ''} ${
          dragActive ? 'ring-2 ring-inset ring-cyan-400' : ''
        }`}
      >
        {!hasMedia && emptySlot}

        {hasMedia && (
          <div
            className="relative w-full h-full flex items-center justify-center transition-transform duration-150 ease-out"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
            }}
          >
            {liveSlot}

            {imageUrl && (
              <img
                src={imageUrl}
                alt={imageAlt}
                draggable={false}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  onImageLoadDims?.({
                    width: img.naturalWidth || 1280,
                    height: img.naturalHeight || 720,
                  });
                }}
                className="w-full h-full object-contain pointer-events-none"
              />
            )}

            {showBoxes && overlayItems.length > 0 && mediaWidth > 0 && mediaHeight > 0 && (
              <VisualDetectionOverlay
                items={overlayItems}
                containerWidth={stageSize.width}
                containerHeight={stageSize.height}
                mediaWidth={mediaWidth}
                mediaHeight={mediaHeight}
                selectedKey={selectedKey}
                onSelect={onSelectKey}
                showLabels={showLabels}
              />
            )}
          </div>
        )}

        {topLeftBadge && <div className="pointer-events-none absolute top-2.5 left-2.5 z-20">{topLeftBadge}</div>}
        {topRightBadge && <div className="pointer-events-none absolute top-2.5 right-2.5 z-20">{topRightBadge}</div>}
        {bottomLeftLegend && (
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-20">{bottomLeftLegend}</div>
        )}
      </div>

      {/* Viewer Control Strip */}
      {hasMedia && (
        <div className="px-3 py-2 border-t border-[#1E2B45] bg-[#0A101D] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => (onToggleBoxes ? onToggleBoxes() : setInternalShowBoxes((v) => !v))}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border whitespace-nowrap ${
                showBoxes
                  ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300'
                  : 'border-[#253554] bg-[#0D1422] text-slate-400 hover:text-slate-200'
              }`}
            >
              <BoxSelect className="w-3 h-3" />
              {showBoxes ? 'Boxes On' : 'Boxes Off'}
            </button>

            <button
              type="button"
              disabled={!showBoxes}
              onClick={() => (onToggleLabels ? onToggleLabels() : setInternalShowLabels((v) => !v))}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border whitespace-nowrap disabled:opacity-40 ${
                showLabels
                  ? 'border-cyan-500/40 bg-cyan-500/12 text-cyan-300'
                  : 'border-[#253554] bg-[#0D1422] text-slate-400 hover:text-slate-200'
              }`}
            >
              <Eye className="w-3 h-3" />
              Labels
            </button>

            {imageUrl && (
              <button
                type="button"
                disabled={exportingPng}
                onClick={() => void handleDownloadAnnotated()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#253554] bg-[#0D1422] hover:border-cyan-500/50 text-slate-200 whitespace-nowrap disabled:opacity-50"
              >
                <Download className="w-3 h-3 text-cyan-400" />
                {exportingPng ? 'Exporting...' : 'Download Annotated Image'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleZoomOut}
              disabled={zoom <= MIN_ZOOM}
              aria-label="Zoom out"
              className="p-1 rounded border border-[#253554] bg-[#0D1422] text-slate-300 hover:text-white disabled:opacity-40"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="min-w-[44px] text-center text-slate-300 tabular-nums">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={handleZoomIn}
              disabled={zoom >= MAX_ZOOM}
              aria-label="Zoom in"
              className="p-1 rounded border border-[#253554] bg-[#0D1422] text-slate-300 hover:text-white disabled:opacity-40"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            {zoom > 1 && (
              <button
                type="button"
                onClick={handleResetView}
                title="Reset zoom and pan"
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#253554] bg-[#0D1422] text-slate-300 hover:text-white"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleToggleFullscreen()}
              title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen inspection'}
              className="p-1 rounded border border-[#253554] bg-[#0D1422] text-slate-300 hover:text-cyan-300"
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
