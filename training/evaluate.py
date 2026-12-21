"""Evaluate a trained YOLOv8n model on validation or holdout test split and save JSON metrics."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from ultralytics import YOLO


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate BattGuard Edge YOLO model")
    parser.add_argument("--weights", default="data/battguard/models/best.pt", help="Path to best.pt")
    parser.add_argument(
        "--data",
        default="data/battguard/datasets/processed/surface_defects_yolo/data.yaml",
        help="Path to data.yaml",
    )
    parser.add_argument("--split", default="test", choices=["val", "test"])
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--output", default="runs/battguard/evaluation_report.json")
    args = parser.parse_args()

    weights_path = Path(args.weights)
    if not weights_path.is_file():
        raise FileNotFoundError(f"Trained weights not found at {weights_path}")

    model = YOLO(str(weights_path))
    metrics = model.val(data=args.data, split=args.split, imgsz=args.imgsz, plots=True)

    names = model.names or {}
    per_class = []
    if hasattr(metrics.box, "ap50") and metrics.box.ap50 is not None:
        for idx, ap50 in enumerate(metrics.box.ap50.tolist()):
            per_class.append({"class_id": idx, "class_name": names.get(idx, f"class_{idx}"), "ap50": round(float(ap50), 5)})

    prec = float(metrics.box.mp)
    rec = float(metrics.box.mr)
    f1 = (2.0 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0

    report = {
        "weights": str(weights_path),
        "split": args.split,
        "precision": round(prec, 5),
        "recall": round(rec, 5),
        "f1_score": round(f1, 5),
        "map50": round(float(metrics.box.map50), 5),
        "map50_95": round(float(metrics.box.map), 5),
        "per_class_ap50": per_class,
    }
    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
