"""Reproducible YOLOv8n training script for BattGuard Edge / Smart Battery Assembly Guardian.

Initial configuration:
- Model: YOLOv8n (pretrained COCO initialization)
- Image size: 640
- Epochs: 100 (with early stopping patience=20)
- Seed: 42
- Saves best.pt, last.pt, results.csv, confusion_matrix.png, results.png, validation predictions,
  training_config.json, and dataset_class_mapping.json.
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import yaml
from ultralytics import YOLO


def main() -> None:
    parser = argparse.ArgumentParser(description="Train BattGuard Edge YOLOv8n detector")
    parser.add_argument(
        "--data",
        default="data/battguard/datasets/processed/surface_defects_yolo/data.yaml",
        help="Path to YOLO data.yaml",
    )
    parser.add_argument("--model", default="yolov8n.pt", help="Pretrained YOLO weights (default: yolov8n.pt)")
    parser.add_argument("--epochs", type=int, default=100)
    parser.add_argument("--patience", type=int, default=20, help="Early stopping patience")
    parser.add_argument("--batch", type=int, default=-1, help="Batch size (-1 for GPU auto-batch)")
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--device", default="", help="cuda device e.g. '0' or 'cpu' (auto if empty)")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--project", default="runs/battguard")
    parser.add_argument("--name", default="yolov8n_surface_defects")
    parser.add_argument("--task-name", default="Task_B_Battery_Surface_Defect_Detection")
    args = parser.parse_args()

    data_path = Path(args.data).resolve()
    if not data_path.is_file():
        raise FileNotFoundError(f"data.yaml not found at: {data_path}")

    data_cfg = yaml.safe_load(data_path.read_text(encoding="utf-8"))
    class_names = data_cfg.get("names", {})
    if isinstance(class_names, dict):
        class_list = [class_names[k] for k in sorted(class_names.keys(), key=int)]
    else:
        class_list = list(class_names)

    model = YOLO(args.model)
    train_kwargs = dict(
        data=str(data_path),
        epochs=args.epochs,
        patience=args.patience,
        batch=args.batch,
        imgsz=args.imgsz,
        seed=args.seed,
        deterministic=True,
        plots=True,
        save=True,
        project=args.project,
        name=args.name,
        exist_ok=True,
    )
    if args.device:
        train_kwargs["device"] = args.device

    results = model.train(**train_kwargs)
    save_dir = Path(getattr(results, "save_dir", Path(args.project) / args.name))

    # Persist reproducibility metadata alongside Ultralytics outputs
    config_out = {
        "base_model": args.model,
        "task_name": args.task_name,
        "data_yaml": str(data_path),
        "imgsz": args.imgsz,
        "epochs": args.epochs,
        "patience": args.patience,
        "batch": args.batch,
        "seed": args.seed,
        "device": args.device or "auto",
        "classes": class_list,
    }
    (save_dir / "training_config.json").write_text(json.dumps(config_out, indent=2), encoding="utf-8")
    (save_dir / "dataset_class_mapping.json").write_text(
        json.dumps({"names": {str(i): n for i, n in enumerate(class_list)}}, indent=2),
        encoding="utf-8",
    )

    # Copy trained best.pt / last.pt to data/battguard/models if present
    best_pt = save_dir / "weights" / "best.pt"
    models_dir = Path("data/battguard/models")
    if best_pt.is_file():
        models_dir.mkdir(parents=True, exist_ok=True)
        shutil.copy2(best_pt, models_dir / "best.pt")
        last_pt = save_dir / "weights" / "last.pt"
        if last_pt.is_file():
            shutil.copy2(last_pt, models_dir / "last.pt")
        print(f"[OK] Saved trained weights to {best_pt} and {models_dir / 'best.pt'}")


if __name__ == "__main__":
    main()
