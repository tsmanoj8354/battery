"""Secure dataset archive extraction with strict path-traversal, size, and YOLO annotation validation."""

from __future__ import annotations

import hashlib
import os
import shutil
import zipfile
from pathlib import Path

ALLOWED_IMAGE_EXT = {".jpg", ".jpeg", ".png"}


def validate_safe_zip_member(target_root: Path, member_name: str) -> Path:
    """Rejects absolute paths, drive prefixes, and '../' traversal escapes."""
    if "\\" in member_name or member_name.startswith("/"):
        raise ValueError(f"Unsafe absolute or backslash path in ZIP: {member_name}")
    resolved_root = target_root.resolve()
    resolved_target = (resolved_root / member_name).resolve()
    if not str(resolved_target).startswith(str(resolved_root) + os.sep):
        raise ValueError(f"Path traversal attempt detected in ZIP: {member_name}")
    return resolved_target


def validate_yolo_label_content(content: str, num_classes: int | None = None) -> tuple[int, list[str]]:
    errors: list[str] = []
    valid_boxes = 0
    for idx, line in enumerate(content.splitlines(), start=1):
        stripped = line.strip()
        if not stripped:
            continue
        parts = stripped.split()
        if len(parts) != 5:
            errors.append(f"Line {idx}: expected 5 values (class cx cy w h)")
            continue
        try:
            cls_id = int(parts[0])
            cx, cy, w, h = map(float, parts[1:])
        except ValueError:
            errors.append(f"Line {idx}: non-numeric annotation value")
            continue
        if cls_id < 0 or (num_classes is not None and cls_id >= num_classes):
            errors.append(f"Line {idx}: invalid class id {cls_id}")
        if not (0.0 <= cx <= 1.0 and 0.0 <= cy <= 1.0 and 0.0 < w <= 1.0 and 0.0 < h <= 1.0):
            errors.append(f"Line {idx}: normalized bounding box out of [0, 1]")
        valid_boxes += 1
    return valid_boxes, errors


def extract_and_validate_dataset_zip(zip_path: Path, dest_dir: Path, max_uncompressed_mb: int = 1024) -> dict:
    dest_dir.mkdir(parents=True, exist_ok=True)
    total_bytes = 0
    max_bytes = max_uncompressed_mb * 1024 * 1024

    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                if info.file_size > max_bytes:
                    raise ValueError("ZIP archive entry exceeds maximum uncompressed size limit.")
                safe_path = validate_safe_zip_member(dest_dir, info.filename)
                safe_path.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src, open(safe_path, "wb") as dst:
                    while True:
                        chunk = src.read(65536)
                        if not chunk:
                            break
                        total_bytes += len(chunk)
                        if total_bytes > max_bytes:
                            raise ValueError("ZIP archive exceeds maximum uncompressed size limit.")
                        dst.write(chunk)
    except Exception:
        shutil.rmtree(dest_dir, ignore_errors=True)
        raise

    seen_hashes: set[str] = set()
    duplicates = 0
    images: list[dict] = []
    issues: list[str] = []

    for img_path in sorted(dest_dir.rglob("*")):
        if not img_path.is_file() or img_path.suffix.lower() not in ALLOWED_IMAGE_EXT:
            continue
        digest = hashlib.sha256(img_path.read_bytes()).hexdigest()
        if digest in seen_hashes:
            duplicates += 1
        seen_hashes.add(digest)

        rel = img_path.relative_to(dest_dir)
        split = "train"
        for part in rel.parts:
            if part.lower() in {"train", "val", "test"}:
                split = part.lower()
                break

        lbl_candidate = dest_dir / "labels" / split / f"{img_path.stem}.txt"
        if not lbl_candidate.exists():
            lbl_candidate = img_path.with_suffix(".txt")

        if lbl_candidate.exists():
            raw_txt = lbl_candidate.read_text(encoding="utf-8", errors="ignore")
            ann_count, errs = validate_yolo_label_content(raw_txt)
        else:
            raw_txt = ""
            ann_count = 0
            errs = ["Missing matching YOLO .txt label file"]

        if errs:
            issues.extend([f"{img_path.name}: {e}" for e in errs])

        images.append(
            {
                "filename": img_path.name,
                "relative_path": str(rel),
                "split": split,
                "sha256": digest,
                "annotation_count": ann_count,
                "is_valid": len(errs) == 0,
                "validation_errors": errs,
                "raw_annotation": raw_txt,
            }
        )

    return {
        "images": images,
        "image_count": len(images),
        "annotated_count": sum(1 for i in images if i["annotation_count"] > 0),
        "invalid_count": sum(1 for i in images if not i["is_valid"]),
        "duplicate_count": duplicates,
        "validation_issues": issues[:100],
    }
