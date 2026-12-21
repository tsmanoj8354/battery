"""Verify, deduplicate, prevent cross-split leakage, preprocess, and report BattGuard Edge datasets.

Uses Python standard library only so it runs in both CPU/sandbox containers and GPU training machines.
Never fabricates images or annotations.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import os
import random
import re
import shutil
import struct
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parents[2]
DATASETS_DIR = ROOT_DIR / "data" / "battguard" / "datasets"
RAW_AQR_DIR = DATASETS_DIR / "raw" / "coatingvision_aqr"
PROCESSED_DIR = DATASETS_DIR / "processed" / "surface_defects_yolo"
ANNOTATIONS_DIR = DATASETS_DIR / "annotations"
REPORTS_DIR = DATASETS_DIR / "reports"

AQR_CLASSES = ["Pinhole", "Surface_Crack", "Delamination"]

BATTGUARD_PROJECT_CLASSES = [
    "Battery Cell",
    "Positive Terminal",
    "Negative Terminal",
    "Connector",
    "Insulation Layer",
    "Mounting Bracket",
    "Incorrect Orientation",
    "Missing Component",
]


@dataclass
class VerifiedImageSample:
    src_image: Path
    src_label: Path
    orig_split: str
    group_id: str
    is_original_unaugmented: bool
    sha256: str
    width: int
    height: int
    boxes: list[tuple[int, float, float, float, float]]


def inspect_image_integrity(path: Path) -> tuple[bool, int, int, str]:
    """Verify JPEG/PNG file header, dimensions, and EOF marker without requiring Pillow/OpenCV."""
    try:
        data = path.read_bytes()
    except OSError as exc:
        return False, 0, 0, f"unreadable: {exc}"
    if len(data) < 24:
        return False, 0, 0, "file too small"

    # PNG check
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        if len(data) >= 24 and data[12:16] == b"IHDR":
            w, h = struct.unpack(">II", data[16:24])
            if w > 0 and h > 0 and b"IEND" in data[-32:]:
                return True, w, h, ""
        return False, 0, 0, "corrupt PNG header or missing IEND"

    # JPEG check
    if data[:2] == b"\xff\xd8":
        if data[-2:] != b"\xff\xd9":
            return False, 0, 0, "truncated JPEG (missing EOI 0xFFD9)"
        idx = 2
        n = len(data)
        while idx + 4 < n:
            if data[idx] != 0xFF:
                idx += 1
                continue
            marker = data[idx + 1]
            idx += 2
            if marker == 0xD9 or marker == 0xDA:
                break
            if marker in (0x00, 0x01) or (0xD0 <= marker <= 0xD7):
                continue
            if idx + 2 > n:
                break
            seg_len = struct.unpack(">H", data[idx : idx + 2])[0]
            if seg_len < 2 or idx + seg_len > n:
                return False, 0, 0, "corrupt JPEG segment length"
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                if idx + 7 <= n:
                    h, w = struct.unpack(">HH", data[idx + 3 : idx + 7])
                    if w > 0 and h > 0:
                        return True, w, h, ""
                return False, 0, 0, "invalid JPEG SOF dimensions"
            idx += seg_len
        return False, 0, 0, "missing JPEG SOF dimensions"

    return False, 0, 0, "unsupported or invalid image signature"


def parse_yolo_label(label_path: Path, num_classes: int) -> tuple[list[tuple[int, float, float, float, float]], list[str]]:
    if not label_path.is_file():
        return [], [f"missing label file: {label_path.name}"]
    errors: list[str] = []
    boxes: list[tuple[int, float, float, float, float]] = []
    raw = label_path.read_text(encoding="utf-8", errors="replace")
    for line_no, line in enumerate(raw.splitlines(), start=1):
        s = line.strip()
        if not s:
            continue
        parts = s.split()
        if len(parts) != 5:
            errors.append(f"{label_path.name}:{line_no} expected 5 columns, got {len(parts)}")
            continue
        try:
            cls_id = int(parts[0])
            cx, cy, bw, bh = map(float, parts[1:])
        except ValueError:
            errors.append(f"{label_path.name}:{line_no} non-numeric coordinate")
            continue
        if cls_id < 0 or cls_id >= num_classes:
            errors.append(f"{label_path.name}:{line_no} class_id {cls_id} out of [0, {num_classes - 1}]")
            continue
        if not (0.0 <= cx <= 1.0 and 0.0 <= cy <= 1.0 and 0.0 < bw <= 1.0 and 0.0 < bh <= 1.0):
            errors.append(f"{label_path.name}:{line_no} normalized coords out of range")
            continue
        boxes.append((cls_id, cx, cy, bw, bh))
    return boxes, errors


def extract_canonical_group_id(filename: str) -> str:
    m = re.search(r"(surface_new_image_\d+|image_\d+)", filename)
    return m.group(1) if m else Path(filename).stem


def is_original_unaugmented(filename: str) -> bool:
    return filename.startswith("orig_image_") or filename.endswith("_orig.jpg") or filename.endswith("_orig.png")


def link_or_copy(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        dst.unlink()
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def prepare_coatingvision_dataset(seed: int = 42) -> dict:
    raw_ds = RAW_AQR_DIR / "dataset"
    if not (raw_ds / "data.yaml").is_file():
        raise FileNotFoundError(
            f"Raw CoatingVision dataset not found at {raw_ds}. Run training/scripts/download_datasets.py first."
        )

    samples: list[VerifiedImageSample] = []
    corrupt_files: list[dict[str, str]] = []
    label_issues: list[str] = []
    seen_hashes: dict[str, str] = {}
    duplicate_files: list[dict[str, str]] = []

    upstream_group_splits: dict[str, set[str]] = defaultdict(set)
    upstream_split_counts: Counter[str] = Counter()

    for split_name in ("train", "val", "test"):
        img_dir = raw_ds / "images" / split_name
        lbl_dir = raw_ds / "labels" / split_name
        if not img_dir.is_dir():
            continue
        for img_path in sorted(img_dir.iterdir()):
            if not img_path.is_file():
                continue
            upstream_split_counts[split_name] += 1
            ok, w, h, err = inspect_image_integrity(img_path)
            if not ok:
                corrupt_files.append({"path": str(img_path.relative_to(ROOT_DIR)), "reason": err})
                continue

            digest = hashlib.sha256(img_path.read_bytes()).hexdigest()
            rel_str = str(img_path.relative_to(raw_ds))
            if digest in seen_hashes:
                duplicate_files.append({"duplicate": rel_str, "original": seen_hashes[digest], "sha256": digest})
                continue
            seen_hashes[digest] = rel_str

            lbl_path = lbl_dir / f"{img_path.stem}.txt"
            boxes, l_errs = parse_yolo_label(lbl_path, len(AQR_CLASSES))
            if l_errs:
                label_issues.extend(l_errs)
                continue

            gid = extract_canonical_group_id(img_path.name)
            upstream_group_splits[gid].add(split_name)
            samples.append(
                VerifiedImageSample(
                    src_image=img_path,
                    src_label=lbl_path,
                    orig_split=split_name,
                    group_id=gid,
                    is_original_unaugmented=is_original_unaugmented(img_path.name),
                    sha256=digest,
                    width=w,
                    height=h,
                    boxes=boxes,
                )
            )

    upstream_leaked_groups = sum(1 for splits in upstream_group_splits.values() if len(splits) > 1)

    # Stratified Group Split by canonical source-frame ID: ensures all 3 defect classes are represented
    # across train / valid / test with ZERO source-frame leakage between splits.
    grouped: dict[str, list[VerifiedImageSample]] = defaultdict(list)
    for s in samples:
        grouped[s.group_id].append(s)

    def group_class_sig(items: list[VerifiedImageSample]) -> tuple[int, ...]:
        clss = sorted({b[0] for it in items for b in it.boxes})
        return tuple(clss)

    buckets: dict[tuple[int, ...], list[str]] = defaultdict(list)
    for gid in sorted(grouped):
        buckets[group_class_sig(grouped[gid])].append(gid)

    rng = random.Random(seed)
    train_group_ids: set[str] = set()
    val_group_ids: set[str] = set()
    test_group_ids: set[str] = set()

    for sig, gids in sorted(buckets.items()):
        rng.shuffle(gids)
        n = len(gids)
        if n < 3:
            train_group_ids.update(gids)
            continue
        n_test = max(1, round(n * 0.15))
        n_val = max(1, round(n * 0.15))
        if n_test + n_val >= n:
            n_test = 1
            n_val = 1
        test_group_ids.update(gids[:n_test])
        val_group_ids.update(gids[n_test : n_test + n_val])
        train_group_ids.update(gids[n_test + n_val :])

    def pick_eval_representatives(items: list[VerifiedImageSample]) -> tuple[list[VerifiedImageSample], int]:
        # Prefer un-augmented originals / direct crops; avoid flooding eval with duplicate flips/jitters
        unaug = [
            it
            for it in items
            if it.is_original_unaugmented or (
                "aug" not in it.src_image.name
                and "hflip" not in it.src_image.name
                and "vflip" not in it.src_image.name
                and "rot" not in it.src_image.name
            )
        ]
        chosen = unaug if unaug else sorted(items, key=lambda x: x.src_image.name)[:1]
        return chosen, max(0, len(items) - len(chosen))

    split_assignments: dict[str, list[VerifiedImageSample]] = {"train": [], "valid": [], "test": []}
    excluded_aug_in_eval = 0

    for gid, items in grouped.items():
        if gid in test_group_ids:
            chosen, skipped = pick_eval_representatives(items)
            split_assignments["test"].extend(chosen)
            excluded_aug_in_eval += skipped
        elif gid in val_group_ids:
            chosen, skipped = pick_eval_representatives(items)
            split_assignments["valid"].extend(chosen)
            excluded_aug_in_eval += skipped
        else:
            split_assignments["train"].extend(items)

    # Clean output folders before writing deterministic split
    for base_root in (PROCESSED_DIR,):
        for sub in ("images", "labels"):
            if (base_root / sub).exists():
                shutil.rmtree(base_root / sub)

    for split_top in ("train", "valid", "test"):
        for sub in ("images", "labels"):
            target = DATASETS_DIR / split_top / sub
            if target.exists():
                shutil.rmtree(target)

    split_stats: dict[str, dict] = {}
    sample_preview_entries: list[dict] = []

    for split_name, items in split_assignments.items():
        class_box_counts: Counter[int] = Counter()
        class_img_counts: Counter[int] = Counter()
        background_imgs = 0
        total_boxes = 0
        resolutions: Counter[str] = Counter()

        for item in sorted(items, key=lambda x: x.src_image.name):
            dst_img = PROCESSED_DIR / "images" / split_name / item.src_image.name
            dst_lbl = PROCESSED_DIR / "labels" / split_name / item.src_label.name
            link_or_copy(item.src_image, dst_img)
            link_or_copy(item.src_label, dst_lbl)

            # Mirror into data/battguard/datasets/{train,valid,test}/{images,labels} via zero-copy hardlinks
            link_or_copy(item.src_image, DATASETS_DIR / split_name / "images" / item.src_image.name)
            link_or_copy(item.src_label, DATASETS_DIR / split_name / "labels" / item.src_label.name)

            resolutions[f"{item.width}x{item.height}"] += 1
            if not item.boxes:
                background_imgs += 1
            seen_cls_in_img = set()
            for cls_id, cx, cy, bw, bh in item.boxes:
                class_box_counts[cls_id] += 1
                total_boxes += 1
                seen_cls_in_img.add(cls_id)
            for cls_id in seen_cls_in_img:
                class_img_counts[cls_id] += 1

            if len(sample_preview_entries) < 12 and len(item.boxes) > 0 and item.is_original_unaugmented:
                sample_preview_entries.append(
                    {
                        "split": split_name,
                        "filename": item.src_image.name,
                        "rel_img_from_reports": f"../processed/surface_defects_yolo/images/{split_name}/{item.src_image.name}",
                        "width": item.width,
                        "height": item.height,
                        "boxes": [
                            {"class_id": b[0], "class_name": AQR_CLASSES[b[0]], "cx": b[1], "cy": b[2], "w": b[3], "h": b[4]}
                            for b in item.boxes
                        ],
                    }
                )

        split_stats[split_name] = {
            "images": len(items),
            "background_images": background_imgs,
            "annotated_images": len(items) - background_imgs,
            "total_boxes": total_boxes,
            "resolutions": dict(resolutions.most_common(5)),
            "boxes_per_class": {AQR_CLASSES[i]: class_box_counts[i] for i in range(len(AQR_CLASSES))},
            "images_per_class": {AQR_CLASSES[i]: class_img_counts[i] for i in range(len(AQR_CLASSES))},
        }

    # Copy dataset license
    if (RAW_AQR_DIR / "LICENSE").is_file():
        shutil.copy2(RAW_AQR_DIR / "LICENSE", PROCESSED_DIR / "LICENSE")
    if (RAW_AQR_DIR / "README_AQR.md").is_file():
        shutil.copy2(RAW_AQR_DIR / "README_AQR.md", PROCESSED_DIR / "README_DATASET.md")

    # Write Ultralytics-compatible data.yaml (relative paths work identically in Colab & local)
    data_yaml_text = (
        "# BattGuard Edge — Battery Electrode Coating Surface Defect Dataset (CoatingVision / AQR-YOLO)\n"
        "# Source DOI: https://doi.org/10.1038/s41597-025-06419-1\n"
        "# Re-grouped with seed=42 to eliminate upstream cross-split source leakage.\n"
        "path: .\n"
        "train: images/train\n"
        "val: images/valid\n"
        "test: images/test\n"
        "nc: 3\n"
        "names:\n"
        "  0: Pinhole\n"
        "  1: Surface_Crack\n"
        "  2: Delamination\n"
    )
    (PROCESSED_DIR / "data.yaml").write_text(data_yaml_text, encoding="utf-8")

    # Verify zero cross-split leakage after re-split
    split_groups_after = {
        sp: {it.group_id for it in items} for sp, items in split_assignments.items()
    }
    overlap_train_val = len(split_groups_after["train"] & split_groups_after["valid"])
    overlap_train_test = len(split_groups_after["train"] & split_groups_after["test"])
    overlap_val_test = len(split_groups_after["valid"] & split_groups_after["test"])

    return {
        "seed": seed,
        "upstream_total_images": sum(upstream_split_counts.values()),
        "upstream_split_counts": dict(upstream_split_counts),
        "upstream_leaked_source_groups": upstream_leaked_groups,
        "corrupt_images_removed": len(corrupt_files),
        "corrupt_details": corrupt_files,
        "exact_sha256_duplicates_removed": len(duplicate_files),
        "duplicate_details": duplicate_files[:25],
        "invalid_label_files_removed": len(label_issues),
        "label_issues": label_issues[:25],
        "augmented_eval_variants_excluded": excluded_aug_in_eval,
        "processed_total_images": sum(len(v) for v in split_assignments.values()),
        "unique_source_groups_total": len(grouped),
        "post_split_group_leakage": {
            "train_valid_overlap": overlap_train_val,
            "train_test_overlap": overlap_train_test,
            "valid_test_overlap": overlap_val_test,
        },
        "splits": split_stats,
        "sample_previews": sample_preview_entries,
    }


def write_reports_and_mappings(prep_stats: dict) -> None:
    ANNOTATIONS_DIR.mkdir(parents=True, exist_ok=True)
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    now_iso = datetime.now(timezone.utc).isoformat()

    # 1. Class mapping JSON
    class_mapping = {
        "generated_at": now_iso,
        "target_battguard_classes": [
            {"id": i, "name": name} for i, name in enumerate(BATTGUARD_PROJECT_CLASSES)
        ],
        "separate_detection_tasks": {
            "Task_A_Battery_Component_Detection": {
                "target_classes": [
                    "Battery Cell",
                    "Positive Terminal",
                    "Negative Terminal",
                    "Connector",
                    "Insulation Layer",
                    "Mounting Bracket",
                ],
                "supported_right_now": [],
                "partially_available_via_external_download": [
                    {
                        "target_class": "Connector",
                        "external_dataset": "EV Battery Components (Roboflow CC BY 4.0)",
                        "external_class": "connector",
                        "status": "Requires ROBOFLOW_API_KEY to download",
                    },
                    {
                        "target_class": "Battery Cell",
                        "external_dataset": "EV Battery Components (Roboflow CC BY 4.0)",
                        "external_class": "battery_module",
                        "status": "Module-level only; NOT direct cell-level equivalent without manual verification/re-annotation",
                    },
                ],
                "unsupported_classes": [
                    "Battery Cell (no direct cell-level bounding boxes in accessible sources)",
                    "Positive Terminal (absent across all verified public datasets)",
                    "Negative Terminal (absent across all verified public datasets)",
                    "Insulation Layer (BSD only marks missing blue-film defect, not intact insulation layers)",
                    "Mounting Bracket (absent across verified public datasets; do not rename b_casing)",
                ],
            },
            "Task_B_Battery_Surface_Defect_Detection": {
                "model_taxonomy": "Separate surface-defect YOLO model (3 classes ready now from CoatingVision / AQR-YOLO)",
                "ready_classes": [
                    {"id": 0, "name": "Pinhole", "source": "CoatingVision / Yorushika114/AQR-YOLO"},
                    {"id": 1, "name": "Surface_Crack", "source": "CoatingVision / Yorushika114/AQR-YOLO"},
                    {"id": 2, "name": "Delamination", "source": "CoatingVision / Yorushika114/AQR-YOLO"},
                ],
                "optional_upon_manual_bsd_download": [
                    "Indentation (Id)",
                    "Explosion valve indentation (Ei)",
                    "Leakage (Le)",
                    "Squeeze (Sq)",
                    "Blue Film deficiency (Bd)",
                ],
            },
            "Task_C_Component_Orientation_Inspection": {
                "target_class": "Incorrect Orientation (class 6)",
                "trained_examples_available": 0,
                "recommended_implementation": (
                    "Primary: geometric PCA/minAreaRect measurement relative to ArUco fixture markers via "
                    "backend/app/vision/aruco_orientation.py once Task A component bounding boxes exist. "
                    "Secondary: collect custom upside-down / misaligned assembly photos and annotate manually."
                ),
            },
            "Task_D_Missing_Component_Inspection": {
                "target_class": "Missing Component (class 7)",
                "trained_examples_available": 0,
                "recommended_implementation": (
                    "Verify detected Task A component counts against SOP step expected_component rules in "
                    "SopWorkflow state machine, or annotate explicit missing-component assembly states."
                ),
            },
        },
    }
    (ANNOTATIONS_DIR / "class_mapping.json").write_text(json.dumps(class_mapping, indent=2), encoding="utf-8")

    # 2. Annotation guidelines Markdown
    guidelines_md = """# BattGuard Edge — Annotation Guidelines & Missing Class Collection Workflow

Because public open datasets do not provide cell-level polarity terminals, intact insulation layers, mounting brackets, or assembly fault states, those classes require targeted custom collection before training a component assembly model.

## Missing / Unsupported Classes Requiring Custom Data

| ID | Target Class | Annotation Rule | Minimum Recommended Samples |
|---|---|---|---|
| 0 | `Battery Cell` | Tight box around each individual lithium cell body (excluding outer pack housing). Do **not** label outer casing as `Battery Cell`. | 400+ images |
| 1 | `Positive Terminal` | Tight box around positive (`+` / red / marked anode/cathode lug) terminal stud or tab only when polarity markings are visually unambiguous. | 500+ images |
| 2 | `Negative Terminal` | Tight box around negative (`-` / black / ground) terminal stud or tab only when clearly distinguishable from positive terminal. | 500+ images |
| 3 | `Connector` | Tight box around BMS/HV/LV harness plugs and receptacles (can initialize from Roboflow `ev-battery-components-edfw3` `connector` class). | 300+ images |
| 4 | `Insulation Layer` | Tight box covering dielectric Kapton/blue PET barrier film or separator sheets between cell rows. | 300+ images |
| 5 | `Mounting Bracket` | Tight box around structural clamping brackets and hold-down plates (not outer enclosure `b_casing`). | 300+ images |
| 6 | `Incorrect Orientation` | Box around rotated/reversed battery cell or connector failing ArUco fixture alignment (`> ±3°` or 180° flipped polarity). | 250+ failure images |
| 7 | `Missing Component` | Box around empty slot/pad where a required terminal fastener, connector, or bracket is absent during the SOP step. | 250+ failure images |

## Compatible Annotation Workflow
1. Capture overhead fixture photos (with 4× `DICT_4X4_50` ArUco markers visible) under consistent station lighting.
2. Import images into **CVAT** or **Label Studio** using YOLO `1.1` / Ultralytics bounding-box export with exact class IDs `0..7`.
3. Split by physical battery pack / capture session (never split adjacent video frames across `train` and `valid`/`test`).
4. Package `images/{train,valid,test}`, `labels/{train,valid,test}`, and `data.yaml` into a `.zip` and upload via **Admin -> Datasets -> Upload** or run `python3 training/scripts/prepare_datasets.py`.
"""
    (ANNOTATIONS_DIR / "annotation_guidelines.md").write_text(guidelines_md, encoding="utf-8")

    # 3. Unified dataset manifest JSON & inventory report
    manifest = {
        "generated_at": now_iso,
        "processed_datasets": [
            {
                "id": "surface_defects_yolo",
                "name": "CoatingVision / AQR-YOLO Battery Surface Defects",
                "path": "data/battguard/datasets/processed/surface_defects_yolo",
                "data_yaml": "data/battguard/datasets/processed/surface_defects_yolo/data.yaml",
                "classes": AQR_CLASSES,
                "task": "Task_B_Battery_Surface_Defect_Detection",
                "licence": "CC BY 4.0 (CoatingVision source data) / AGPL-3.0 (AQR-YOLO repo)",
                "ready_for_training": True,
                "stats": prep_stats,
            }
        ],
        "external_pending_datasets": [
            {
                "id": "ev_battery_components",
                "name": "EV Battery Components",
                "source_url": "https://universe.roboflow.com/mour250027044/ev-battery-components-edfw3",
                "licence": "CC BY 4.0",
                "classes": ["nut", "b_casing", "battery_module", "bms_unit", "busbar", "connector", "high_volt_cable", "low_volt_cable"],
                "download_status": "blocked_requires_roboflow_api_key",
                "ready_for_training": False,
            },
            {
                "id": "bsd_daef",
                "name": "BSD (Battery Surface Defect) via DAEF",
                "source_url": "https://github.com/sober-white/DAEF",
                "archive_url": "https://pan.baidu.com/s/1GS3CKhxnUPV_73OZjhLuSQ?pwd=hcqm",
                "licence": "Apache-2.0 (DAEF repo) / academic research dataset",
                "classes": ["Indentation (Id)", "Explosion valve indentation (Ei)", "Leakage (Le)", "Squeeze (Sq)", "Blue Film deficiency (Bd)"],
                "download_status": "partial_configs_only_5.77GB_archive_on_baidu_pan",
                "ready_for_training": False,
            },
        ],
    }
    (ANNOTATIONS_DIR / "dataset_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    (REPORTS_DIR / "dataset_inventory_report.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    (REPORTS_DIR / "dataset_statistics.json").write_text(json.dumps(prep_stats, indent=2), encoding="utf-8")

    # 4. Dataset source report Markdown
    source_md = """# BattGuard Edge — Dataset Source Report

| # | Dataset Name | Source URL | Images | Classes | Format | Licence | Download Status | Project Suitability |
|---|---|---|---|---|---|---|---|---|
| 1 | **CoatingVision / AQR-YOLO (Extended)** | https://github.com/Yorushika114/AQR-YOLO (DOI: `10.1038/s41597-025-06419-1`) | 9,070 raw / verified in processed split | `Pinhole`, `Surface_Crack`, `Delamination` (3 classes) | YOLO `.txt` + `data.yaml` | CC BY 4.0 (source data) / AGPL-3.0 (repo) | **Downloaded & Verified** | **High** for Battery Surface Defect Detection (Task B) |
| 2 | **EV Battery Components** | https://universe.roboflow.com/mour250027044/ev-battery-components-edfw3 | ~1,014 | `nut`, `b_casing`, `battery_module`, `bms_unit`, `busbar`, `connector`, `high_volt_cable`, `low_volt_cable` (8 classes) | Roboflow YOLOv8 / COCO | CC BY 4.0 | **Requires `ROBOFLOW_API_KEY`** (HTTP 403 Cloudflare anonymously) | **High** for `connector` & pack components (Task A) |
| 3 | **BSD (Battery Surface Defect) / DAEF** | https://github.com/sober-white/DAEF | 1,266 (5,184x3,456 px, 5.77 GB) | `Id` Indentation, `Ei` Explosion valve indentation, `Le` Leakage, `Sq` Squeeze, `Bd` Blue Film deficiency | COCO JSON | Apache-2.0 (repo) | **Partial** (configs cloned; 5.77 GB image archive on Baidu Pan) | **High** for cell shell/valve/leakage defects (Task B) |
| 4 | *Battery Defect Detection 7346* (Checked & Rejected) | https://github.com/lonlonago/Battery-Defect-Detection-Dataset-7346-imagesVOC-YOLO-format | 3 preview files only | `Battery swollen`, `Damaged battery`, `Well battery` | VOC + YOLO | None (`NOASSERTION`) | **Rejected (Paywalled: $89 Stripe link)** | Not usable automatically |
"""
    (REPORTS_DIR / "dataset_source_report.md").write_text(source_md, encoding="utf-8")

    # 5. Licence report Markdown
    licence_md = """# BattGuard Edge — Dataset Licence Report

1. **CoatingVision / AQR-YOLO (`data/battguard/datasets/raw/coatingvision_aqr`)**
   - Source scientific dataset (`Sampath et al., Scientific Data, DOI: 10.1038/s41597-025-06419-1`): **CC BY 4.0** (attribution required).
   - GitHub wrapper repository (`Yorushika114/AQR-YOLO`): **AGPL-3.0** (`data/battguard/datasets/raw/coatingvision_aqr/LICENSE`).
   - Note: Training standard `YOLOv8n` from Ultralytics using the extracted dataset still depends on Ultralytics' AGPL-3.0 / Enterprise licensing terms at training time; exported ONNX artifacts run cleanly under ONNX Runtime MIT license once trained.
2. **DAEF / BSD (`data/battguard/datasets/raw/bsd_daef`)**
   - Code & YAML configs (`sober-white/DAEF`): **Apache-2.0** (`data/battguard/datasets/raw/bsd_daef/LICENSE`).
   - External BSD 5.77 GB images (Baidu Pan): verify upstream academic terms before commercial redistribution.
3. **EV Battery Components (`mour250027044/ev-battery-components-edfw3`)**
   - **CC BY 4.0**: Commercial and adaptive use permitted with attribution to `Mour250027044` on Roboflow Universe.
"""
    (REPORTS_DIR / "dataset_licence_report.md").write_text(licence_md, encoding="utf-8")

    # 6. Class distribution report Markdown
    sp = prep_stats["splits"]
    leak = prep_stats["post_split_group_leakage"]
    dist_md = f"""# BattGuard Edge — Dataset Statistics & Class Distribution Report

Generated: `{now_iso}`  
Dataset: `data/battguard/datasets/processed/surface_defects_yolo` (`seed={prep_stats['seed']}`)

## Integrity & Anti-Leakage Audit
- **Upstream raw images scanned:** {prep_stats['upstream_total_images']}
- **Corrupt / unreadable images removed:** {prep_stats['corrupt_images_removed']}
- **Exact SHA-256 duplicates removed:** {prep_stats['exact_sha256_duplicates_removed']}
- **Invalid label files removed:** {prep_stats['invalid_label_files_removed']}
- **Upstream source-frame groups leaked across splits (fixed!):** {prep_stats['upstream_leaked_source_groups']}
- **Augmented variants excluded from `valid`/`test` evaluation splits:** {prep_stats['augmented_eval_variants_excluded']}
- **Post-preprocessing cross-split group overlap:** train∩valid=`{leak['train_valid_overlap']}`, train∩test=`{leak['train_test_overlap']}`, valid∩test=`{leak['valid_test_overlap']}`

## Split Summary
| Split | Images | Annotated Images | Background Images | Total Boxes | Pinhole | Surface_Crack | Delamination |
|---|---:|---:|---:|---:|---:|---:|---:|
| **train** | {sp['train']['images']} | {sp['train']['annotated_images']} | {sp['train']['background_images']} | {sp['train']['total_boxes']} | {sp['train']['boxes_per_class']['Pinhole']} | {sp['train']['boxes_per_class']['Surface_Crack']} | {sp['train']['boxes_per_class']['Delamination']} |
| **valid** | {sp['valid']['images']} | {sp['valid']['annotated_images']} | {sp['valid']['background_images']} | {sp['valid']['total_boxes']} | {sp['valid']['boxes_per_class']['Pinhole']} | {sp['valid']['boxes_per_class']['Surface_Crack']} | {sp['valid']['boxes_per_class']['Delamination']} |
| **test** | {sp['test']['images']} | {sp['test']['annotated_images']} | {sp['test']['background_images']} | {sp['test']['total_boxes']} | {sp['test']['boxes_per_class']['Pinhole']} | {sp['test']['boxes_per_class']['Surface_Crack']} | {sp['test']['boxes_per_class']['Delamination']} |
"""
    (REPORTS_DIR / "class_distribution_report.md").write_text(dist_md, encoding="utf-8")

    # 7. Annotation visual sample gallery (HTML + SVG bounding boxes referencing real split images)
    colors = {0: "#06B6D4", 1: "#F59E0B", 2: "#EF4444"}
    cards_html = []
    for sample in prep_stats["sample_previews"]:
        rects = []
        for b in sample["boxes"]:
            x = (b["cx"] - b["w"] / 2.0) * 100.0
            y = (b["cy"] - b["h"] / 2.0) * 100.0
            w = b["w"] * 100.0
            h = b["h"] * 100.0
            c = colors.get(b["class_id"], "#10B981")
            rects.append(
                f'<rect x="{x:.2f}" y="{y:.2f}" width="{w:.2f}" height="{h:.2f}" fill="none" stroke="{c}" stroke-width="0.9"/>'
                f'<text x="{x:.2f}" y="{max(3.5, y - 0.8):.2f}" fill="{c}" font-size="3.2" font-family="monospace">{html.escape(b["class_name"])}</text>'
            )
        cards_html.append(
            f"""<div style="background:#0D1422;border:1px solid #1E2B45;border-radius:8px;padding:12px">
  <div style="font:12px monospace;color:#94A3B8;margin-bottom:8px">{html.escape(sample['split'])} / {html.escape(sample['filename'])} ({sample['width']}x{sample['height']})</div>
  <div style="position:relative;display:inline-block;width:100%">
    <img src="{html.escape(sample['rel_img_from_reports'])}" style="width:100%;display:block;border-radius:4px"/>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none">{''.join(rects)}</svg>
  </div>
</div>"""
        )
    samples_html = f"""<!doctype html>
<html><head><meta charset="utf-8"><title>BattGuard Annotation Verification Samples</title></head>
<body style="background:#070B14;color:#E2E8F0;font-family:sans-serif;padding:24px">
<h1>Annotation Verification Samples (CoatingVision / Surface Defects)</h1>
<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px">{''.join(cards_html)}</div>
</body></html>"""
    (REPORTS_DIR / "annotation_samples.html").write_text(samples_html, encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify and prepare YOLO datasets without split leakage")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    stats = prepare_coatingvision_dataset(seed=args.seed)
    write_reports_and_mappings(stats)
    print(json.dumps({k: v for k, v in stats.items() if k not in ("sample_previews", "duplicate_details")}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
