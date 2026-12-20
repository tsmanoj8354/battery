"""Server-side append-only SHA-256 hash-chained audit logging using canonical JSON.

Note: A database-only hash chain detects accidental edits and ordinary tampering, but
cannot guarantee immutability against a privileged DB administrator. Configure
AUDIT_ANCHOR_WEBHOOK_URL or write-once storage (S3 Object Lock / WORM) for stronger assurance.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.entities import AuditLog

GENESIS_HASH = "0" * 64


def canonical_json(payload: dict[str, Any]) -> str:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def compute_sha256(content: str | bytes) -> str:
    data = content.encode("utf-8") if isinstance(content, str) else content
    return hashlib.sha256(data).hexdigest()


def build_record_payload(record: AuditLog) -> dict[str, Any]:
    created_dt = (
        record.created_at
        if record.created_at.tzinfo is not None
        else record.created_at.replace(tzinfo=timezone.utc)
    )
    return {
        "sequence_number": record.sequence_number,
        "battery_serial": record.battery_serial,
        "operator_id": record.operator_id,
        "station_id": record.station_id,
        "sop_version": record.sop_version,
        "assembly_step": record.assembly_step,
        "detection_result": record.detection_result,
        "confidence_score": None if record.confidence_score is None else round(float(record.confidence_score), 4),
        "model_version": record.model_version,
        "keyframe_hash": record.keyframe_hash,
        "previous_hash": record.previous_hash,
        "created_at": created_dt.astimezone(timezone.utc).isoformat(),
    }


def append_audit_record(
    db: Session,
    *,
    battery_serial: str,
    operator_id: str,
    station_id: str,
    sop_version: str,
    assembly_step: str,
    detection_result: str,
    confidence_score: float | None,
    model_version: str,
    keyframe_hash: str,
) -> AuditLog:
    latest = db.execute(select(AuditLog).order_by(AuditLog.sequence_number.desc()).limit(1)).scalar_one_or_none()
    seq = 1 if latest is None else latest.sequence_number + 1
    prev_hash = GENESIS_HASH if latest is None else latest.current_hash
    now = datetime.now(timezone.utc)

    record = AuditLog(
        sequence_number=seq,
        battery_serial=battery_serial,
        operator_id=operator_id,
        station_id=station_id,
        sop_version=sop_version,
        assembly_step=assembly_step,
        detection_result=detection_result,
        confidence_score=confidence_score,
        model_version=model_version,
        keyframe_hash=keyframe_hash,
        previous_hash=prev_hash,
        current_hash="",
        created_at=now,
    )
    record.current_hash = compute_sha256(canonical_json(build_record_payload(record)))
    db.add(record)
    db.flush()
    return record


def verify_audit_chain(db: Session) -> dict[str, Any]:
    records = db.execute(select(AuditLog).order_by(AuditLog.sequence_number.asc())).scalars().all()
    verified_at = datetime.now(timezone.utc).isoformat()
    note = (
        "Hash chain verified against PostgreSQL records. "
        "For protection against privileged DB tampering, enable immutable WORM storage or external hash anchoring."
    )
    if not records:
        return {
            "is_valid": True,
            "checked_records": 0,
            "broken_at_sequence": None,
            "message": "Audit ledger is empty.",
            "verified_at": verified_at,
            "storage_note": note,
        }

    expected_prev = GENESIS_HASH
    for rec in records:
        if rec.previous_hash != expected_prev:
            return {
                "is_valid": False,
                "checked_records": len(records),
                "broken_at_sequence": rec.sequence_number,
                "message": f"Broken hash link at sequence #{rec.sequence_number}.",
                "verified_at": verified_at,
                "storage_note": note,
            }
        recomputed = compute_sha256(canonical_json(build_record_payload(rec)))
        if recomputed != rec.current_hash:
            return {
                "is_valid": False,
                "checked_records": len(records),
                "broken_at_sequence": rec.sequence_number,
                "message": f"SHA-256 mismatch detected at sequence #{rec.sequence_number}.",
                "verified_at": verified_at,
                "storage_note": note,
            }
        expected_prev = rec.current_hash

    return {
        "is_valid": True,
        "checked_records": len(records),
        "broken_at_sequence": None,
        "message": f"All {len(records)} server-side audit records verified cleanly.",
        "verified_at": verified_at,
        "storage_note": note,
    }
