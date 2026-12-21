"""Real Ultralytics YOLO and ONNX Runtime inference engine.

Never returns fabricated detections: raises RuntimeError if no valid model artifact is loaded.
"""

from __future__ import annotations

import ast
import json
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from app.core.config import settings

CLASS_NAMES = [
    "Battery Cell",
    "Positive Terminal",
    "Negative Terminal",
    "Connector",
    "Insulation Layer",
    "Mounting Bracket",
    "Incorrect Orientation",
    "Missing Component",
]

DEFECT_KEYWORDS = (
    "pinhole",
    "surface_crack",
    "surface crack",
    "delamination",
    "indentation",
    "leakage",
    "squeeze",
    "blue film",
    "incorrect orientation",
    "missing component",
    "crack",
    "scratch",
    "defect",
    "dent",
    "rupture",
    "damaged",
    "abnormal",
)


def is_defect_class(class_name: str) -> bool:
    norm = (class_name or "").strip().lower().replace("-", " ")
    return any(kw in norm for kw in DEFECT_KEYWORDS)


def _default_class_map() -> dict[int, str]:
    return {idx: name for idx, name in enumerate(CLASS_NAMES)}


def _normalize_names_mapping(raw: Any) -> dict[int, str] | None:
    if raw is None:
        return None
    parsed: Any = raw
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return None
        try:
            parsed = json.loads(text)
        except Exception:
            try:
                parsed = ast.literal_eval(text)
            except Exception:
                return None

    if isinstance(parsed, list):
        return {idx: str(name) for idx, name in enumerate(parsed)}
    if isinstance(parsed, dict):
        out: dict[int, str] = {}
        for k, v in parsed.items():
            try:
                out[int(k)] = str(v)
            except (TypeError, ValueError):
                continue
        return out or None
    return None


def _load_sidecar_names(model_path: Path) -> dict[int, str] | None:
    candidates = [
        model_path.with_suffix(".meta.json"),
        model_path.parent / "dataset_class_mapping.json",
    ]
    for candidate in candidates:
        if not candidate.is_file():
            continue
        try:
            payload = json.loads(candidate.read_text(encoding="utf-8"))
        except Exception:
            continue
        if isinstance(payload, dict):
            for key in ("names", "classes", "model_classes"):
                mapping = _normalize_names_mapping(payload.get(key))
                if mapping:
                    return mapping
    return None


class InferenceEngine:
    def __init__(self) -> None:
        self._yolo_model: Any = None
        self._onnx_session: Any = None
        self.active_model_version: str | None = None
        self.active_backend: str | None = None  # 'ultralytics' | 'onnxruntime'
        self.load_error: str | None = None
        self.class_names: dict[int, str] = _default_class_map()

    @property
    def is_loaded(self) -> bool:
        return self._yolo_model is not None or self._onnx_session is not None

    def get_status(self) -> dict[str, Any]:
        """Returns real model runtime and weight availability status."""
        onnx_installed = False
        ultralytics_installed = False
        try:
            import onnxruntime  # noqa: F401
            onnx_installed = True
        except ImportError:
            pass
        try:
            import ultralytics  # noqa: F401
            ultralytics_installed = True
        except ImportError:
            pass

        onnx_cfg = (settings.default_onnx_model_path or "").strip()
        yolo_cfg = (settings.default_yolo_model_path or "").strip()
        onnx_exists = bool(onnx_cfg and Path(onnx_cfg).is_file())
        yolo_exists = bool(yolo_cfg and Path(yolo_cfg).is_file())
        has_configured_file = onnx_exists or yolo_exists
        configured_missing = bool((onnx_cfg and not onnx_exists) or (yolo_cfg and not yolo_exists))

        models_dir = Path(settings.models_dir)
        weights_found = False
        try:
            if models_dir.is_dir():
                weights_found = any(
                    p.is_file() and p.suffix.lower() in (".onnx", ".pt")
                    for p in models_dir.rglob("*")
                )
        except OSError:
            weights_found = False

        if self.is_loaded:
            label = "AI MODEL READY"
            status_code = "ready"
            detail = f"Active {self.active_backend} model version: {self.active_model_version or 'loaded'}."
        elif self.load_error:
            label = "AI MODEL ERROR"
            status_code = "error"
            detail = self.load_error
        elif configured_missing and not weights_found:
            missing_name = Path(onnx_cfg or yolo_cfg).name
            label = "MODEL NOT FOUND"
            status_code = "model_not_found"
            detail = f"MODEL NOT FOUND — Configured model file does not exist on server storage: {missing_name}"
        elif weights_found:
            label = "MODEL NOT CONFIGURED"
            status_code = "not_configured"
            detail = "MODEL NOT CONFIGURED — Weight files exist on disk but no model is activated or loaded."
        else:
            label = "MODEL NOT CONFIGURED"
            status_code = "not_configured"
            detail = "MODEL NOT CONFIGURED — No active YOLO or ONNX model weights are deployed."

        return {
            "loaded": self.is_loaded,
            "status": status_code,
            "label": label,
            "detail": detail,
            "backend": self.active_backend,
            "active_model_version": self.active_model_version,
            "active_classes": [self.class_names[k] for k in sorted(self.class_names)] if self.is_loaded else [],
            "onnx_runtime_available": onnx_installed,
            "ultralytics_available": ultralytics_installed,
            "weights_on_disk": has_configured_file or weights_found,
        }

    def load_ultralytics(self, weights_path: str, version: str) -> None:
        path = Path(weights_path)
        if not path.is_file():
            self.load_error = f"MODEL NOT FOUND — YOLO weights file not found: {path.name}"
            raise FileNotFoundError(f"YOLO weights file not found: {weights_path}")
        try:
            from ultralytics import YOLO  # lazy import

            model = YOLO(str(path))
            names = _normalize_names_mapping(getattr(model, "names", None)) or _load_sidecar_names(path)
            self._yolo_model = model
            self._onnx_session = None
            self.class_names = names or _default_class_map()
            self.active_model_version = version
            self.active_backend = "ultralytics"
            self.load_error = None
        except Exception as exc:
            self.load_error = f"Failed to load YOLO model ({exc.__class__.__name__})."
            raise

    def load_onnx(self, onnx_path: str, version: str) -> None:
        path = Path(onnx_path)
        if not path.is_file():
            self.load_error = f"MODEL NOT FOUND — ONNX artifact not found: {path.name}"
            raise FileNotFoundError(f"ONNX artifact not found: {onnx_path}")
        try:
            import onnxruntime as ort

            sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
            self.verify_onnx_session(sess)
            names = None
            try:
                meta = sess.get_modelmeta()
                if meta and getattr(meta, "custom_metadata_map", None):
                    names = _normalize_names_mapping(meta.custom_metadata_map.get("names"))
            except Exception:
                names = None
            if not names:
                names = _load_sidecar_names(path)

            self._onnx_session = sess
            self._yolo_model = None
            self.class_names = names or _default_class_map()
            self.active_model_version = version
            self.active_backend = "onnxruntime"
            self.load_error = None
        except Exception as exc:
            self.load_error = f"Failed to load ONNX model ({exc.__class__.__name__})."
            raise

    @staticmethod
    def verify_onnx_session(session: Any) -> None:
        """Runs a synthetic shape-check forward pass to validate ONNX Runtime execution."""
        inp = session.get_inputs()[0]
        shape = [dim if isinstance(dim, int) and dim > 0 else 1 for dim in inp.shape]
        if len(shape) == 4 and shape[2] == 1:
            shape[2], shape[3] = 640, 640
        dummy = np.zeros(shape, dtype=np.float32)
        outputs = session.run(None, {inp.name: dummy})
        if not outputs or outputs[0] is None:
            raise ValueError("ONNX Runtime returned empty inference output.")

    def predict(
        self,
        image_bgr: np.ndarray,
        conf_threshold: float | None = None,
    ) -> tuple[list[dict[str, Any]], float]:
        if not self.is_loaded:
            raise RuntimeError(
                "No YOLO or ONNX model is currently loaded. Train or activate a validated model first."
            )

        threshold = conf_threshold if conf_threshold is not None else settings.confidence_threshold
        t0 = time.perf_counter()
        h, w = image_bgr.shape[:2]
        detections: list[dict[str, Any]] = []

        if self._yolo_model is not None:
            results = self._yolo_model.predict(image_bgr, conf=threshold, verbose=False)
            for res in results:
                names = _normalize_names_mapping(getattr(res, "names", None)) or self.class_names
                for box in res.boxes:
                    xyxy = box.xyxy[0].tolist()
                    cls_id = int(box.cls[0].item())
                    conf = float(box.conf[0].item())
                    cls_name = str(names.get(cls_id, self.class_names.get(cls_id, f"class_{cls_id}")))
                    detections.append(
                        {
                            "class_id": cls_id,
                            "class_name": cls_name,
                            "confidence": conf,
                            "bbox_xyxy_norm": [
                                round(max(0.0, xyxy[0] / w), 5),
                                round(max(0.0, xyxy[1] / h), 5),
                                round(min(1.0, xyxy[2] / w), 5),
                                round(min(1.0, xyxy[3] / h), 5),
                            ],
                            "bbox_xyxy_px": (int(xyxy[0]), int(xyxy[1]), int(xyxy[2]), int(xyxy[3])),
                        }
                    )
        else:
            # ONNX Runtime CPU preprocessing (resize to model input)
            inp = self._onnx_session.get_inputs()[0]
            _, _, ih, iw = [d if isinstance(d, int) and d > 0 else 640 for d in inp.shape]
            resized = cv2.resize(image_bgr, (iw, ih))
            rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
            tensor = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))[None, ...]
            outputs = self._onnx_session.run(None, {inp.name: tensor})
            preds = outputs[0]
            # Standard YOLOv8/v11 ONNX output parsing (1, 4+num_cls, num_boxes) or (1, num_boxes, 4+num_cls)
            if preds.ndim == 3:
                arr = np.squeeze(preds, axis=0)
                if arr.shape[0] < arr.shape[1] and arr.shape[0] <= 128:
                    arr = arr.T
                boxes_xywh: list[list[float]] = []
                scores_list: list[float] = []
                class_ids: list[int] = []
                for row in arr:
                    if row.shape[0] <= 4:
                        continue
                    cx, cy, bw, bh = float(row[0]), float(row[1]), float(row[2]), float(row[3])
                    cls_scores = row[4:]
                    cls_id = int(np.argmax(cls_scores))
                    conf = float(cls_scores[cls_id])
                    if conf < threshold or bw <= 0 or bh <= 0:
                        continue
                    x_min = (cx - bw / 2.0) * (w / iw)
                    y_min = (cy - bh / 2.0) * (h / ih)
                    boxes_xywh.append([x_min, y_min, bw * (w / iw), bh * (h / ih)])
                    scores_list.append(conf)
                    class_ids.append(cls_id)

                if boxes_xywh:
                    indices = cv2.dnn.NMSBoxes(boxes_xywh, scores_list, threshold, 0.45)
                    flat_indices = np.array(indices).flatten().tolist() if len(indices) > 0 else []
                    for idx in flat_indices:
                        bx, by, bwidth, bheight = boxes_xywh[idx]
                        cls_id = class_ids[idx]
                        conf = scores_list[idx]
                        px1 = max(0, min(w - 1, int(bx)))
                        py1 = max(0, min(h - 1, int(by)))
                        px2 = max(px1 + 1, min(w, int(bx + bwidth)))
                        py2 = max(py1 + 1, min(h, int(by + bheight)))
                        detections.append(
                            {
                                "class_id": cls_id,
                                "class_name": self.class_names.get(cls_id, f"class_{cls_id}"),
                                "confidence": conf,
                                "bbox_xyxy_norm": [
                                    round(px1 / w, 5),
                                    round(py1 / h, 5),
                                    round(px2 / w, 5),
                                    round(py2 / h, 5),
                                ],
                                "bbox_xyxy_px": (px1, py1, px2, py2),
                            }
                        )

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return detections, round(elapsed_ms, 2)


inference_engine = InferenceEngine()
