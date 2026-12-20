"""Unit tests verifying ZIP path-traversal blocking, YOLO label checks, and SHA-256 hash-chain integrity."""

from pathlib import Path
import pytest

from app.audit.hash_chain import canonical_json, compute_sha256
from app.services.dataset_service import validate_safe_zip_member, validate_yolo_label_content


def test_rejects_zip_path_traversal(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        validate_safe_zip_member(tmp_path, "../etc/passwd")
    with pytest.raises(ValueError):
        validate_safe_zip_member(tmp_path, "/abs/path.txt")
    with pytest.raises(ValueError):
        validate_safe_zip_member(tmp_path, "images\\evil.jpg")


def test_allows_safe_zip_member(tmp_path: Path) -> None:
    out = validate_safe_zip_member(tmp_path, "images/train/sample_01.jpg")
    assert str(out).startswith(str(tmp_path.resolve()))


def test_yolo_label_validation() -> None:
    count, errs = validate_yolo_label_content("0 0.5 0.5 0.2 0.3\n1 0.2 0.4 0.1 0.1", num_classes=8)
    assert count == 2
    assert errs == []

    _, bad_errs = validate_yolo_label_content("9 1.5 0.5 0.2 0.3", num_classes=8)
    assert len(bad_errs) == 2


def test_canonical_hash_chain_determinism() -> None:
    p1 = canonical_json({"b": 2, "a": 1})
    p2 = canonical_json({"a": 1, "b": 2})
    assert p1 == p2
    assert compute_sha256(p1) == compute_sha256(p2)


def test_audit_naive_datetime_normalizes_to_utc() -> None:
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from app.audit.hash_chain import build_record_payload

    naive_dt = datetime(2026, 1, 15, 12, 30, 0)
    aware_dt = datetime(2026, 1, 15, 12, 30, 0, tzinfo=timezone.utc)
    base = {
        "sequence_number": 1,
        "battery_serial": "BG-01",
        "operator_id": "ADM-01",
        "station_id": "STN-A01",
        "sop_version": "v1.0",
        "assembly_step": "Step 1",
        "detection_result": "PASS",
        "confidence_score": 0.95,
        "model_version": "v1",
        "keyframe_hash": "a" * 64,
        "previous_hash": "0" * 64,
    }
    p_naive = build_record_payload(SimpleNamespace(created_at=naive_dt, **base))
    p_aware = build_record_payload(SimpleNamespace(created_at=aware_dt, **base))
    assert p_naive == p_aware
    assert p_naive["created_at"] == "2026-01-15T12:30:00+00:00"


def test_pdf_report_handles_warnings_xml_chars_and_measurements() -> None:
    from app.services.report_service import generate_inspection_pdf

    pdf = generate_inspection_pdf(
        report_number="RPT-TEST-001",
        inspection_id="ins-123",
        battery_serial="BAT<R&D>-01",
        owner_name="Ada & Grace",
        owner_email="ada@example.com",
        model_version="v1.0-onnx",
        overall_status="FAIL",
        polarity_status="REVERSED",
        orientation_summary="1 component reversed",
        inference_ms=23.4,
        created_at="2026-01-15T12:30:00+00:00",
        detections=[
            {
                "class_name": "Positive Terminal",
                "confidence": 0.91,
                "orientation_deg": 180.0,
                "expected_angle_deg": 0.0,
                "verification_status": "INCORRECT_ORIENTATION",
            }
        ],
        battery_health_records=[
            {
                "measured_at": "2026-01-15T12:00:00+00:00",
                "voltage_v": 48.2,
                "temperature_c": 24.5,
                "capacity_mah": 5200,
                "soc_pct": 88.0,
                "soh_pct": 97.5,
                "measurement_source": "BMS-CAN-01",
            }
        ],
    )
    assert pdf.startswith(b"%PDF-1.4")
    assert len(pdf) > 300

