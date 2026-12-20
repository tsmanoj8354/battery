"""Private file storage with path confinement, image validation, and automatic guest temp retention cleanup."""

from __future__ import annotations

import hashlib
import os
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.core.config import settings

ALLOWED_IMAGE_TYPES: dict[str, str] = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}

_SAFE_KEY_RE = re.compile(r"^[A-Za-z0-9/_\-\.]+$")


def validate_image_upload(raw: bytes, content_type: str | None, filename: str | None) -> tuple[str, str]:
    max_bytes = settings.max_image_upload_mb * 1024 * 1024
    if not raw:
        raise ValueError("Uploaded image file is empty.")
    if len(raw) > max_bytes:
        raise ValueError(f"Image exceeds {settings.max_image_upload_mb} MB limit.")
    ct = (content_type or "").lower().split(";")[0].strip()
    if ct not in ALLOWED_IMAGE_TYPES:
        ext_guess = Path(filename or "").suffix.lower()
        if ext_guess in (".jpg", ".jpeg"):
            ct = "image/jpeg"
        elif ext_guess == ".png":
            ct = "image/png"
        elif ext_guess == ".webp":
            ct = "image/webp"
        else:
            raise ValueError("Unsupported image format. Allowed: JPEG, PNG, WebP.")
    # Basic magic-byte check to prevent masqueraded non-image payloads
    if ct == "image/jpeg" and not raw.startswith(b"\xff\xd8\xff"):
        raise ValueError("File bytes do not match JPEG signature.")
    if ct == "image/png" and not raw.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("File bytes do not match PNG signature.")
    if ct == "image/webp" and not (len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"):
        raise ValueError("File bytes do not match WebP signature.")
    return ct, ALLOWED_IMAGE_TYPES[ct]


def _confine_path(base_dir: Path, storage_key: str) -> Path:
    if not storage_key or ".." in storage_key or storage_key.startswith("/") or "\\" in storage_key:
        raise ValueError("Invalid storage key.")
    if not _SAFE_KEY_RE.match(storage_key):
        raise ValueError("Storage key contains disallowed characters.")
    base = base_dir.resolve()
    target = (base / storage_key).resolve()
    if not str(target).startswith(str(base) + os.sep):
        raise ValueError("Resolved path escapes authorized storage directory.")
    return target


def save_private_user_photo(user_id: str, raw: bytes, ext: str) -> tuple[str, str, int]:
    settings.ensure_storage_dirs()
    safe_uid = re.sub(r"[^A-Za-z0-9\-]", "", user_id)
    storage_key = f"{safe_uid}/{uuid.uuid4().hex}{ext}"
    path = _confine_path(settings.private_photos_dir, storage_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    digest = hashlib.sha256(raw).hexdigest()
    return storage_key, digest, len(raw)


def read_private_user_photo(storage_key: str) -> bytes:
    path = _confine_path(settings.private_photos_dir, storage_key)
    if not path.is_file():
        raise FileNotFoundError("Private photo artifact missing on storage.")
    return path.read_bytes()


def delete_private_user_photo(storage_key: str) -> None:
    try:
        path = _confine_path(settings.private_photos_dir, storage_key)
        path.unlink(missing_ok=True)
    except ValueError:
        pass


def save_guest_temp_photo(raw: bytes, ext: str) -> tuple[str, datetime]:
    settings.ensure_storage_dirs()
    storage_key = f"guest_{uuid.uuid4().hex}{ext}"
    path = _confine_path(settings.guest_temp_dir, storage_key)
    path.write_bytes(raw)
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=settings.guest_temp_retention_minutes)
    return storage_key, expires_at


def read_guest_temp_photo(storage_key: str) -> bytes:
    path = _confine_path(settings.guest_temp_dir, storage_key)
    if not path.is_file():
        raise FileNotFoundError("Temporary guest image has expired or been cleaned up.")
    return path.read_bytes()


def delete_guest_temp_photo(storage_key: str) -> None:
    try:
        path = _confine_path(settings.guest_temp_dir, storage_key)
        path.unlink(missing_ok=True)
    except ValueError:
        pass


def cleanup_expired_guest_files() -> int:
    """Deletes temporary guest images older than GUEST_TEMP_RETENTION_MINUTES."""
    settings.ensure_storage_dirs()
    guest_dir = Path(settings.guest_temp_dir)
    cutoff = time.time() - (settings.guest_temp_retention_minutes * 60)
    removed = 0
    for entry in guest_dir.iterdir():
        if not entry.is_file() or entry.name.startswith("."):
            continue
        try:
            if entry.stat().st_mtime < cutoff:
                entry.unlink(missing_ok=True)
                removed += 1
        except OSError:
            continue
    return removed


def get_guest_storage_status() -> dict[str, object]:
    """Verifies guest temporary storage writability, cleans expired files, and returns non-secret stats."""
    try:
        removed = cleanup_expired_guest_files()
        guest_dir = Path(settings.guest_temp_dir)
        probe = guest_dir / f".health_probe_{uuid.uuid4().hex[:8]}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        active_files = sum(
            1 for entry in guest_dir.iterdir() if entry.is_file() and not entry.name.startswith(".")
        )
        return {
            "ready": True,
            "expired_files_removed": removed,
            "active_temp_files": active_files,
            "retention_minutes": settings.guest_temp_retention_minutes,
            "error": None,
        }
    except Exception as exc:
        return {
            "ready": False,
            "expired_files_removed": 0,
            "active_temp_files": 0,
            "retention_minutes": settings.guest_temp_retention_minutes,
            "error": f"Guest temp storage error ({exc.__class__.__name__})",
        }


def save_private_report_pdf(user_id: str, pdf_bytes: bytes) -> tuple[str, str, int]:
    settings.ensure_storage_dirs()
    safe_uid = re.sub(r"[^A-Za-z0-9\-]", "", user_id)
    storage_key = f"{safe_uid}/report_{uuid.uuid4().hex}.pdf"
    path = _confine_path(settings.private_reports_dir, storage_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(pdf_bytes)
    return storage_key, hashlib.sha256(pdf_bytes).hexdigest(), len(pdf_bytes)


def read_private_report_pdf(storage_key: str) -> bytes:
    path = _confine_path(settings.private_reports_dir, storage_key)
    if not path.is_file():
        raise FileNotFoundError("PDF report file not found in private storage.")
    return path.read_bytes()
