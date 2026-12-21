"""Convert COCO-format object detection annotations (e.g., BSD / DAEF) to YOLO detection format."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path


def convert_split(
    split_name: str,
    images_dir: Path,
    ann_file: Path,
    out_root: Path,
    category_id_to_yolo: dict[int, int],
) -> tuple[int, int]:
    data = json.loads(ann_file.read_text(encoding="utf-8"))
    images_by_id = {img["id"]: img for img in data.get("images", [])}
    anns_by_img: dict[int, list[dict]] = {}
    for ann in data.get("annotations", []):
        if ann.get("iscrowd", 0):
            continue
        anns_by_img.setdefault(ann["image_id"], []).append(ann)

    out_img_dir = out_root / "images" / split_name
    out_lbl_dir = out_root / "labels" / split_name
    out_img_dir.mkdir(parents=True, exist_ok=True)
    out_lbl_dir.mkdir(parents=True, exist_ok=True)

    written = 0
    boxes_total = 0
    for img_id, img in images_by_id.items():
        file_name = img["file_name"]
        src_img = images_dir / file_name
        if not src_img.is_file():
            continue
        w = float(img["width"])
        h = float(img["height"])
        if w <= 0 or h <= 0:
            continue

        lines: list[str] = []
        for ann in anns_by_img.get(img_id, []):
            cat_id = ann["category_id"]
            if cat_id not in category_id_to_yolo:
                continue
            bx, by, bw, bh = map(float, ann["bbox"])
            if bw <= 0 or bh <= 0:
                continue
            cx = max(0.0, min(1.0, (bx + bw / 2.0) / w))
            cy = max(0.0, min(1.0, (by + bh / 2.0) / h))
            nw = max(0.0, min(1.0, bw / w))
            nh = max(0.0, min(1.0, bh / h))
            if nw <= 0 or nh <= 0:
                continue
            lines.append(f"{category_id_to_yolo[cat_id]} {cx:.6f} {cy:.6f} {nw:.6f} {nh:.6f}")
            boxes_total += 1

        dst_img = out_img_dir / Path(file_name).name
        if not dst_img.exists():
            try:
                os.link(src_img, dst_img)
            except OSError:
                shutil.copy2(src_img, dst_img)

        dst_lbl = out_lbl_dir / f"{Path(file_name).stem}.txt"
        dst_lbl.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
        written += 1

    return written, boxes_total


def main() -> int:
    parser = argparse.ArgumentParser(description="Convert COCO dataset (train/val/test) to YOLO format")
    parser.add_argument("--source", required=True, help="Root folder containing train/val/test COCO folders")
    parser.add_argument("--out", required=True, help="Output YOLO dataset folder")
    args = parser.parse_args()

    src_root = Path(args.source).resolve()
    out_root = Path(args.out).resolve()
    if not src_root.is_dir():
        print(f"[ERROR] Source directory not found: {src_root}")
        return 1

    split_candidates = [
        ("train", src_root / "train" / "images", src_root / "train" / "annotations" / "instances_train.json"),
        ("valid", src_root / "val" / "images", src_root / "val" / "annotations" / "instances_val.json"),
        ("test", src_root / "test" / "images", src_root / "test" / "annotations" / "instances_test.json"),
    ]

    first_ann = next((ann for _, _, ann in split_candidates if ann.is_file()), None)
    if not first_ann:
        print("[ERROR] No COCO instances_{train,val,test}.json files found under source.")
        return 1

    coco_meta = json.loads(first_ann.read_text(encoding="utf-8"))
    categories = sorted(coco_meta.get("categories", []), key=lambda c: c["id"])
    cat_map = {c["id"]: idx for idx, c in enumerate(categories)}
    names_yaml = "\n".join(f"  {idx}: {c['name']}" for idx, c in enumerate(categories))

    out_root.mkdir(parents=True, exist_ok=True)
    for split_name, img_dir, ann_file in split_candidates:
        if img_dir.is_dir() and ann_file.is_file():
            imgs, boxes = convert_split(split_name, img_dir, ann_file, out_root, cat_map)
            print(f"[OK] {split_name}: {imgs} images, {boxes} boxes")

    yaml_text = f"path: {out_root}\ntrain: images/train\nval: images/valid\ntest: images/test\nnames:\n{names_yaml}\n"
    (out_root / "data.yaml").write_text(yaml_text, encoding="utf-8")
    print(f"[OK] Wrote {out_root / 'data.yaml'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
