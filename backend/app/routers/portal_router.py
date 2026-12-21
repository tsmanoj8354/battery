"""Public Guest Scan, User Personal Records/Ownership, and Administrator RBAC API routes."""

from __future__ import annotations

import hashlib
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

import cv2
import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai.inference_engine import inference_engine, is_defect_class
from app.audit.hash_chain import append_audit_record
from app.core.config import settings
from app.core.security import (
    create_guest_claim_token,
    decode_guest_claim_token,
    ensure_default_roles,
    ensure_user_role_link,
    get_current_user,
    get_user_permissions,
    hash_token,
    require_admin,
)
from app.database.session import get_db
from app.models.entities import (
    Alert,
    AuditLog,
    BatteryHealthRecord,
    BatteryUnit,
    DatasetVersion,
    Detection,
    GuestSession,
    Inspection,
    ModelVersion,
    Permission,
    Report,
    Role,
    Station,
    TrainingJob,
    UploadedPhoto,
    User,
    VerificationRecord,
    WorkerDevice,
)
from app.routers.auth_router import serialize_user
from app.services.report_service import generate_inspection_pdf
from app.services.storage_service import (
    cleanup_expired_guest_files,
    delete_guest_temp_photo,
    delete_private_user_photo,
    read_guest_temp_photo,
    read_private_report_pdf,
    read_private_user_photo,
    save_guest_temp_photo,
    save_private_report_pdf,
    save_private_user_photo,
    validate_image_upload,
)
from app.vision.aruco_orientation import ArUcoFixtureCalibrator

public_router = APIRouter(prefix="/api/public", tags=["public-guest"])
user_router = APIRouter(prefix="/api/user", tags=["user-portal"])
admin_router = APIRouter(prefix="/api/admin", tags=["admin-portal"])

_calibrator = ArUcoFixtureCalibrator(settings.aruco_dict)


def _run_real_inference_pipeline(raw: bytes) -> tuple[list[dict[str, Any]], float, int, bool, str, str, str]:
    """Executes actual YOLO/ONNX + ArUco orientation check; raises 503 if no model is loaded."""
    if not inference_engine.is_loaded:
        model_info = inference_engine.get_status()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(model_info.get("detail") or "MODEL NOT CONFIGURED — No YOLO/ONNX model is currently loaded."),
        )

    arr = np.frombuffer(raw, dtype=np.uint8)
    image_bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if image_bgr is None:
        raise HTTPException(status_code=400, detail="Unable to decode image file.")

    marker_count, fixture_angle, calibrated = _calibrator.detect_reference_frame(image_bgr)
    preds, inference_ms = inference_engine.predict(image_bgr, settings.confidence_threshold)

    enriched: list[dict[str, Any]] = []
    overall_status = "PASS"
    polarity_issues = 0
    defect_count = 0
    for p in preds:
        meas = _calibrator.measure_component_orientation(
            image_bgr,
            p["bbox_xyxy_px"],
            fixture_angle,
            expected_angle_deg=0.0,
            tolerance_deg=settings.orientation_tolerance_deg,
        )
        ver_status = meas.status
        if p["confidence"] < settings.confidence_threshold:
            ver_status = "LOW_CONFIDENCE"
            if overall_status == "PASS":
                overall_status = "HOLD"
        elif is_defect_class(p["class_name"]):
            ver_status = "DEFECT_DETECTED"
            overall_status = "FAIL"
            defect_count += 1
        elif ver_status == "INCORRECT_ORIENTATION":
            overall_status = "FAIL"
            if "terminal" in p["class_name"].lower() or "polarity" in p["class_name"].lower():
                polarity_issues += 1

        enriched.append(
            {
                "class_id": p["class_id"],
                "class_name": p["class_name"],
                "confidence": p["confidence"],
                "bbox_xyxy": p["bbox_xyxy_norm"],
                "orientation_deg": meas.orientation_deg,
                "expected_angle_deg": 0.0,
                "angle_error_deg": meas.angle_error_deg,
                "verification_status": ver_status,
            }
        )

    if not enriched:
        polarity_status = "NO_DETECTIONS"
        orientation_summary = f"No detected objects; ArUco markers={marker_count}; calibrated={calibrated}"
    elif defect_count > 0:
        polarity_status = "DEFECT_DETECTED"
        orientation_summary = f"{defect_count} defect(s) flagged out of {len(enriched)} detection(s); ArUco markers={marker_count}"
    else:
        polarity_status = "REVERSED" if polarity_issues > 0 else "VERIFIED"
        orientation_summary = f"{len(enriched)} detection(s) analyzed; ArUco markers={marker_count}; calibrated={calibrated}"
    return enriched, inference_ms, marker_count, calibrated, overall_status, polarity_status, orientation_summary


def _persist_user_inspection_and_report(
    db: Session,
    *,
    user: User,
    raw: bytes,
    filename: str,
    content_type: str,
    ext: str,
    battery_serial: str,
    station_code: str,
    sop_step_number: int,
    enriched: list[dict[str, Any]],
    inference_ms: float,
    marker_count: int,
    calibrated: bool,
    overall_status: str,
    polarity_status: str,
    orientation_summary: str,
) -> dict[str, Any]:
    storage_key, sha256_hex, size_bytes = save_private_user_photo(user.id, raw, ext)
    photo = UploadedPhoto(
        owner_user_id=user.id,
        storage_key=storage_key,
        original_filename=filename[:255],
        content_type=content_type,
        file_size_bytes=size_bytes,
        sha256=sha256_hex,
        is_temporary=False,
    )
    db.add(photo)
    db.flush()

    serial_clean = (battery_serial or f"UNSERIALIZED-{uuid.uuid4().hex[:6].upper()}").strip()[:80]
    unit = db.execute(select(BatteryUnit).where(BatteryUnit.serial_number == serial_clean)).scalar_one_or_none()
    if not unit:
        unit = BatteryUnit(serial_number=serial_clean)
        db.add(unit)
        db.flush()

    model_ver = inference_engine.active_model_version or "unknown"
    ins = Inspection(
        owner_user_id=user.id,
        battery_unit_id=unit.id,
        battery_serial=serial_clean,
        operator_id=user.id,
        photo_id=photo.id,
        model_version_name=model_ver,
        sop_step_number=sop_step_number,
        keyframe_hash=sha256_hex,
        inference_ms=inference_ms,
        aruco_markers_detected=marker_count,
        homography_calibrated=calibrated,
        polarity_status=polarity_status,
        orientation_summary=orientation_summary,
        overall_status=overall_status,
    )
    db.add(ins)
    db.flush()

    for det in enriched:
        db.add(Detection(inspection_id=ins.id, **det))

    avg_conf = sum(d["confidence"] for d in enriched) / len(enriched) if enriched else None
    db.add(
        VerificationRecord(
            battery_serial=serial_clean,
            operator_id=user.operator_code,
            station_code=station_code,
            sop_version="v1.0",
            step_number=sop_step_number,
            model_version=model_ver,
            inspection_id=ins.id,
            overall_status=overall_status,
            detections_count=len(enriched),
            avg_confidence=avg_conf,
            inference_ms=inference_ms,
        )
    )

    bh_rows = db.execute(
        select(BatteryHealthRecord)
        .where(
            BatteryHealthRecord.owner_user_id == user.id,
            BatteryHealthRecord.battery_serial == serial_clean,
        )
        .order_by(BatteryHealthRecord.measured_at.desc())
        .limit(5)
    ).scalars().all()
    bh_payload = [
        {
            "measured_at": r.measured_at.isoformat(),
            "voltage_v": r.voltage_v,
            "temperature_c": r.temperature_c,
            "capacity_mah": r.capacity_mah,
            "soc_pct": r.soc_pct,
            "soh_pct": r.soh_pct,
            "measurement_source": r.measurement_source,
        }
        for r in bh_rows
    ]

    report_number = f"RPT-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
    pdf_bytes = generate_inspection_pdf(
        report_number=report_number,
        inspection_id=ins.id,
        battery_serial=serial_clean,
        owner_name=user.full_name,
        owner_email=user.email,
        model_version=model_ver,
        overall_status=overall_status,
        polarity_status=polarity_status,
        orientation_summary=orientation_summary,
        inference_ms=inference_ms,
        created_at=ins.created_at.isoformat(),
        detections=enriched,
        photo_bytes=raw if content_type in ("image/jpeg", "image/png") else None,
        battery_health_records=bh_payload or None,
    )
    rep_key, rep_sha, rep_size = save_private_report_pdf(user.id, pdf_bytes)
    report = Report(
        owner_user_id=user.id,
        inspection_id=ins.id,
        report_number=report_number,
        title=f"Inspection Report — {serial_clean}",
        storage_key=rep_key,
        sha256=rep_sha,
        file_size_bytes=rep_size,
        overall_status=overall_status,
    )
    db.add(report)

    audit = append_audit_record(
        db,
        battery_serial=serial_clean,
        operator_id=user.operator_code,
        station_id=station_code,
        sop_version="v1.0",
        assembly_step=f"User Scan Step {sop_step_number}",
        detection_result=f"{overall_status} ({len(enriched)} detections)",
        confidence_score=avg_conf,
        model_version=model_ver,
        keyframe_hash=sha256_hex,
    )
    db.commit()
    return {
        "id": ins.id,
        "battery_serial": serial_clean,
        "photo_id": photo.id,
        "report_id": report.id,
        "report_number": report.report_number,
        "model_version": model_ver,
        "sop_step_number": sop_step_number,
        "inference_ms": inference_ms,
        "aruco_markers_detected": marker_count,
        "homography_calibrated": calibrated,
        "polarity_status": polarity_status,
        "orientation_summary": orientation_summary,
        "overall_status": overall_status,
        "detections": enriched,
        "audit_hash": audit.current_hash,
        "saved_to_account": True,
        "created_at": ins.created_at.isoformat(),
    }


# ----------------------- Public Guest Scanning -----------------------

@public_router.post("/scan")
async def public_guest_scan(
    file: UploadFile = File(...),
    guest_session_token: str | None = Form(default=None),
    battery_serial: str | None = Form(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    cleanup_expired_guest_files()
    raw = await file.read()
    try:
        content_type, ext = validate_image_upload(raw, file.content_type, file.filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    enriched, inference_ms, marker_count, calibrated, overall_status, polarity_status, orientation_summary = (
        _run_real_inference_pipeline(raw)
    )

    temp_key, expires_at = save_guest_temp_photo(raw, ext)

    # Anonymized guest session tracking (never stores user account or permanent personal photo)
    raw_guest_id = (guest_session_token or "").strip()[:128] or uuid.uuid4().hex
    guest_hash = hash_token(raw_guest_id)
    now = datetime.now(timezone.utc)
    try:
        gs = db.execute(select(GuestSession).where(GuestSession.session_token_hash == guest_hash)).scalar_one_or_none()
        if not gs:
            gs = GuestSession(
                session_token_hash=guest_hash,
                scans_count=1,
                last_scan_at=now,
                expires_at=expires_at,
                temp_files_cleaned=False,
            )
            db.add(gs)
        else:
            gs.scans_count += 1
            gs.last_scan_at = now
            gs.expires_at = expires_at
            gs.temp_files_cleaned = False
        db.commit()
    except Exception as exc:
        db.rollback()
        delete_guest_temp_photo(temp_key)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Temporary guest session tracking unavailable. Please retry.",
        ) from exc

    scan_summary = {
        "battery_serial": (battery_serial or "").strip()[:80],
        "filename": (file.filename or "guest_capture.jpg")[:255],
        "content_type": content_type,
        "ext": ext,
        "model_version": inference_engine.active_model_version or "unknown",
        "inference_ms": inference_ms,
        "aruco_markers_detected": marker_count,
        "homography_calibrated": calibrated,
        "overall_status": overall_status,
        "polarity_status": polarity_status,
        "orientation_summary": orientation_summary,
        "detections": enriched,
    }
    claim_token = create_guest_claim_token(temp_key, scan_summary)

    return {
        "guest_mode": True,
        "saved_to_account": False,
        "guest_session_token": raw_guest_id,
        "guest_claim_token": claim_token,
        "temp_expires_at": expires_at.isoformat(),
        "retention_minutes": settings.guest_temp_retention_minutes,
        "battery_serial": scan_summary["battery_serial"] or None,
        "model_version": scan_summary["model_version"],
        "inference_ms": inference_ms,
        "aruco_markers_detected": marker_count,
        "homography_calibrated": calibrated,
        "polarity_status": polarity_status,
        "orientation_summary": orientation_summary,
        "overall_status": overall_status,
        "detections": enriched,
    }


class DiscardGuestScanIn(BaseModel):
    guest_claim_token: str = Field(min_length=20)


@public_router.post("/discard")
def public_guest_discard(payload: DiscardGuestScanIn) -> dict[str, bool]:
    """Allows a public guest to immediately delete their own temporary scan image using its signed claim token."""
    decoded = decode_guest_claim_token(payload.guest_claim_token)
    storage_key = str(decoded.get("storage_key") or "")
    if storage_key:
        delete_guest_temp_photo(storage_key)
    return {"discarded": True}


# ----------------------- User Portal (Strict Ownership) -----------------------

@user_router.get("/dashboard")
def user_dashboard(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    total = db.execute(select(func.count(Inspection.id)).where(Inspection.owner_user_id == user.id)).scalar_one()
    passed = db.execute(
        select(func.count(Inspection.id)).where(Inspection.owner_user_id == user.id, Inspection.overall_status == "PASS")
    ).scalar_one()
    failed = db.execute(
        select(func.count(Inspection.id)).where(Inspection.owner_user_id == user.id, Inspection.overall_status == "FAIL")
    ).scalar_one()
    photos_count = db.execute(
        select(func.count(UploadedPhoto.id)).where(
            UploadedPhoto.owner_user_id == user.id, UploadedPhoto.deleted_at.is_(None)
        )
    ).scalar_one()
    reports_count = db.execute(select(func.count(Report.id)).where(Report.owner_user_id == user.id)).scalar_one()

    recent = db.execute(
        select(Inspection)
        .where(Inspection.owner_user_id == user.id)
        .order_by(Inspection.created_at.desc())
        .limit(10)
    ).scalars().all()

    trends_map: dict[str, dict[str, int]] = defaultdict(lambda: {"passed": 0, "failed": 0, "hold": 0})
    all_user_ins = db.execute(
        select(Inspection).where(Inspection.owner_user_id == user.id).order_by(Inspection.created_at.desc()).limit(200)
    ).scalars().all()
    for row in all_user_ins:
        day = row.created_at.strftime("%Y-%m-%d")
        if row.overall_status == "PASS":
            trends_map[day]["passed"] += 1
        elif row.overall_status == "FAIL":
            trends_map[day]["failed"] += 1
        else:
            trends_map[day]["hold"] += 1

    return {
        "total_scans": total,
        "successful_inspections": passed,
        "failed_inspections": failed,
        "photos_count": photos_count,
        "reports_count": reports_count,
        "trends": [{"date": k, **v} for k, v in sorted(trends_map.items())],
        "recent_scans": [
            {
                "id": r.id,
                "battery_serial": r.battery_serial,
                "overall_status": r.overall_status,
                "model_version": r.model_version_name,
                "inference_ms": r.inference_ms,
                "created_at": r.created_at.isoformat(),
            }
            for r in recent
        ],
    }


@user_router.get("/profile")
def get_user_profile(user: User = Depends(get_current_user)) -> dict[str, Any]:
    return serialize_user(user)


class ProfileUpdateIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=160)
    organization: str | None = Field(default=None, max_length=160)
    employee_id: str | None = Field(default=None, max_length=80)


@user_router.put("/profile")
def update_user_profile(
    payload: ProfileUpdateIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    user.full_name = payload.full_name.strip()
    user.organization = payload.organization.strip() if payload.organization else None
    user.employee_id = payload.employee_id.strip() if payload.employee_id else None
    db.commit()
    db.refresh(user)
    return serialize_user(user)


@user_router.post("/scan")
async def authenticated_user_scan(
    file: UploadFile = File(...),
    battery_serial: str = Form(default=""),
    station_code: str = Form(default="WEB-SCAN"),
    sop_step_number: int = Form(default=1),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    raw = await file.read()
    try:
        content_type, ext = validate_image_upload(raw, file.content_type, file.filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    enriched, inference_ms, marker_count, calibrated, overall_status, polarity_status, orientation_summary = (
        _run_real_inference_pipeline(raw)
    )
    return _persist_user_inspection_and_report(
        db,
        user=user,
        raw=raw,
        filename=file.filename or "scan.jpg",
        content_type=content_type,
        ext=ext,
        battery_serial=battery_serial,
        station_code=station_code,
        sop_step_number=sop_step_number,
        enriched=enriched,
        inference_ms=inference_ms,
        marker_count=marker_count,
        calibrated=calibrated,
        overall_status=overall_status,
        polarity_status=polarity_status,
        orientation_summary=orientation_summary,
    )


class ClaimGuestScanIn(BaseModel):
    guest_claim_token: str = Field(min_length=20)
    battery_serial: str | None = Field(default=None, max_length=80)
    confirm_save: bool


@user_router.post("/claim-guest-scan")
def claim_guest_scan(
    payload: ClaimGuestScanIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if not payload.confirm_save:
        raise HTTPException(status_code=400, detail="Explicit confirmation required to save a guest scan.")

    decoded = decode_guest_claim_token(payload.guest_claim_token)
    storage_key = str(decoded["storage_key"])
    summary = decoded.get("summary")
    if not isinstance(summary, dict):
        raise HTTPException(status_code=400, detail="Malformed guest scan payload.")

    try:
        raw = read_guest_temp_photo(storage_key)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    result = _persist_user_inspection_and_report(
        db,
        user=user,
        raw=raw,
        filename=str(summary.get("filename") or "guest_capture.jpg"),
        content_type=str(summary.get("content_type") or "image/jpeg"),
        ext=str(summary.get("ext") or ".jpg"),
        battery_serial=payload.battery_serial or str(summary.get("battery_serial") or ""),
        station_code="GUEST-CONVERT",
        sop_step_number=1,
        enriched=list(summary.get("detections") or []),
        inference_ms=float(summary.get("inference_ms") or 0.0),
        marker_count=int(summary.get("aruco_markers_detected") or 0),
        calibrated=bool(summary.get("homography_calibrated")),
        overall_status=str(summary.get("overall_status") or "HOLD"),
        polarity_status=str(summary.get("polarity_status") or "UNKNOWN"),
        orientation_summary=str(summary.get("orientation_summary") or ""),
    )
    delete_guest_temp_photo(storage_key)
    return result


@user_router.get("/inspections")
def list_user_inspections(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    stmt = select(Inspection).where(Inspection.owner_user_id == user.id)
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.order_by(Inspection.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
    ).scalars().all()
    ins_ids = [r.id for r in rows]
    report_map: dict[str, str] = {}
    if ins_ids:
        rep_rows = db.execute(
            select(Report.inspection_id, Report.id).where(
                Report.owner_user_id == user.id, Report.inspection_id.in_(ins_ids)
            )
        ).all()
        report_map = {insp_id: rep_id for insp_id, rep_id in rep_rows}
    return {
        "items": [
            {
                "id": r.id,
                "battery_serial": r.battery_serial,
                "photo_id": r.photo_id,
                "report_id": report_map.get(r.id),
                "model_version": r.model_version_name,
                "overall_status": r.overall_status,
                "polarity_status": r.polarity_status,
                "orientation_summary": r.orientation_summary,
                "inference_ms": r.inference_ms,
                "detections_count": len(r.detections),
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@user_router.get("/inspections/{inspection_id}")
def get_user_inspection(
    inspection_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    ins = db.get(Inspection, inspection_id)
    if not ins or ins.owner_user_id != user.id:
        raise HTTPException(status_code=404, detail="Inspection record not found.")
    report = db.execute(
        select(Report).where(Report.inspection_id == ins.id, Report.owner_user_id == user.id)
    ).scalar_one_or_none()
    return {
        "id": ins.id,
        "battery_serial": ins.battery_serial,
        "photo_id": ins.photo_id,
        "report_id": report.id if report else None,
        "model_version": ins.model_version_name,
        "overall_status": ins.overall_status,
        "polarity_status": ins.polarity_status,
        "orientation_summary": ins.orientation_summary,
        "inference_ms": ins.inference_ms,
        "aruco_markers_detected": ins.aruco_markers_detected,
        "homography_calibrated": ins.homography_calibrated,
        "created_at": ins.created_at.isoformat(),
        "detections": [
            {
                "id": d.id,
                "class_id": d.class_id,
                "class_name": d.class_name,
                "confidence": d.confidence,
                "bbox_xyxy": d.bbox_xyxy,
                "orientation_deg": d.orientation_deg,
                "expected_angle_deg": d.expected_angle_deg,
                "angle_error_deg": d.angle_error_deg,
                "verification_status": d.verification_status,
            }
            for d in ins.detections
        ],
    }


@user_router.get("/photos")
def list_user_photos(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    rows = db.execute(
        select(UploadedPhoto)
        .where(UploadedPhoto.owner_user_id == user.id, UploadedPhoto.deleted_at.is_(None))
        .order_by(UploadedPhoto.created_at.desc())
    ).scalars().all()
    items = []
    for p in rows:
        ins = db.execute(
            select(Inspection).where(Inspection.photo_id == p.id, Inspection.owner_user_id == user.id)
        ).scalars().first()
        items.append(
            {
                "id": p.id,
                "inspection_id": ins.id if ins else None,
                "battery_serial": ins.battery_serial if ins else None,
                "original_filename": p.original_filename,
                "content_type": p.content_type,
                "file_size_bytes": p.file_size_bytes,
                "sha256": p.sha256,
                "created_at": p.created_at.isoformat(),
            }
        )
    return items


@user_router.get("/photos/{photo_id}/file")
def get_user_photo_file(
    photo_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    photo = db.get(UploadedPhoto, photo_id)
    if not photo or photo.deleted_at is not None or photo.owner_user_id != user.id:
        raise HTTPException(status_code=404, detail="Photo not found.")
    try:
        data = read_private_user_photo(photo.storage_key)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="Photo file unavailable.") from exc
    return Response(content=data, media_type=photo.content_type, headers={"Cache-Control": "private, no-store"})


@user_router.delete("/photos/{photo_id}", status_code=204)
def delete_user_photo(
    photo_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    photo = db.get(UploadedPhoto, photo_id)
    if not photo or photo.deleted_at is not None or photo.owner_user_id != user.id:
        raise HTTPException(status_code=404, detail="Photo not found.")
    delete_private_user_photo(photo.storage_key)
    photo.deleted_at = datetime.now(timezone.utc)
    db.commit()
    return Response(status_code=204)


@user_router.get("/battery-health")
def list_battery_health(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    rows = db.execute(
        select(BatteryHealthRecord)
        .where(BatteryHealthRecord.owner_user_id == user.id)
        .order_by(BatteryHealthRecord.measured_at.desc())
        .limit(100)
    ).scalars().all()
    return [
        {
            "id": r.id,
            "battery_serial": r.battery_serial,
            "voltage_v": r.voltage_v,
            "temperature_c": r.temperature_c,
            "capacity_mah": r.capacity_mah,
            "soc_pct": r.soc_pct,
            "soh_pct": r.soh_pct,
            "measurement_source": r.measurement_source,
            "notes": r.notes,
            "measured_at": r.measured_at.isoformat(),
        }
        for r in rows
    ]


class BatteryHealthCreateIn(BaseModel):
    battery_serial: str = Field(min_length=1, max_length=80)
    voltage_v: float | None = Field(default=None, ge=0, le=2000)
    temperature_c: float | None = Field(default=None, ge=-60, le=200)
    capacity_mah: float | None = Field(default=None, ge=0, le=1_000_000)
    soc_pct: float | None = Field(default=None, ge=0, le=100)
    soh_pct: float | None = Field(default=None, ge=0, le=100)
    measurement_source: str = Field(min_length=2, max_length=80)
    notes: str | None = Field(default=None, max_length=500)


@user_router.post("/battery-health", status_code=201)
def add_battery_health_record(
    payload: BatteryHealthCreateIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if all(
        v is None
        for v in (payload.voltage_v, payload.temperature_c, payload.capacity_mah, payload.soc_pct, payload.soh_pct)
    ):
        raise HTTPException(status_code=400, detail="Provide at least one actual measured battery parameter.")
    rec = BatteryHealthRecord(
        owner_user_id=user.id,
        battery_serial=payload.battery_serial.strip(),
        voltage_v=payload.voltage_v,
        temperature_c=payload.temperature_c,
        capacity_mah=payload.capacity_mah,
        soc_pct=payload.soc_pct,
        soh_pct=payload.soh_pct,
        measurement_source=payload.measurement_source.strip(),
        notes=payload.notes.strip() if payload.notes else None,
    )
    db.add(rec)
    db.commit()
    db.refresh(rec)
    return {
        "id": rec.id,
        "battery_serial": rec.battery_serial,
        "voltage_v": rec.voltage_v,
        "temperature_c": rec.temperature_c,
        "capacity_mah": rec.capacity_mah,
        "soc_pct": rec.soc_pct,
        "soh_pct": rec.soh_pct,
        "measurement_source": rec.measurement_source,
        "notes": rec.notes,
        "measured_at": rec.measured_at.isoformat(),
    }


@user_router.get("/reports")
def list_user_reports(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    rows = db.execute(
        select(Report).where(Report.owner_user_id == user.id).order_by(Report.created_at.desc())
    ).scalars().all()
    return [
        {
            "id": r.id,
            "inspection_id": r.inspection_id,
            "report_number": r.report_number,
            "title": r.title,
            "overall_status": r.overall_status,
            "file_size_bytes": r.file_size_bytes,
            "sha256": r.sha256,
            "created_at": r.created_at.isoformat(),
        }
        for r in rows
    ]


@user_router.get("/reports/{report_id}")
def get_user_report(
    report_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    r = db.get(Report, report_id)
    if not r or r.owner_user_id != user.id:
        raise HTTPException(status_code=404, detail="Report not found.")
    return {
        "id": r.id,
        "inspection_id": r.inspection_id,
        "report_number": r.report_number,
        "title": r.title,
        "overall_status": r.overall_status,
        "file_size_bytes": r.file_size_bytes,
        "sha256": r.sha256,
        "created_at": r.created_at.isoformat(),
    }


@user_router.get("/reports/{report_id}/download")
def download_user_report(
    report_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    r = db.get(Report, report_id)
    if not r or r.owner_user_id != user.id:
        raise HTTPException(status_code=404, detail="Report not found.")
    try:
        pdf_bytes = read_private_report_pdf(r.storage_key)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=404, detail="PDF file unavailable in storage.") from exc
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{r.report_number}.pdf"',
            "Cache-Control": "private, no-store",
        },
    )


# ----------------------- Admin Portal (Strict Role Guard) -----------------------

@admin_router.get("/dashboard")
def admin_dashboard(_: User = Depends(require_admin), db: Session = Depends(get_db)) -> dict[str, Any]:
    return {
        "total_users": db.execute(select(func.count(User.id))).scalar_one(),
        "active_users": db.execute(select(func.count(User.id)).where(User.is_active.is_(True))).scalar_one(),
        "guest_sessions": db.execute(select(func.count(GuestSession.id))).scalar_one(),
        "total_inspections": db.execute(select(func.count(Inspection.id))).scalar_one(),
        "total_datasets": db.execute(select(func.count(DatasetVersion.id))).scalar_one(),
        "training_jobs": db.execute(select(func.count(TrainingJob.id))).scalar_one(),
        "models_count": db.execute(select(func.count(ModelVersion.id))).scalar_one(),
        "open_alerts": db.execute(select(func.count(Alert.id)).where(Alert.acknowledged.is_(False))).scalar_one(),
        "audit_logs": db.execute(select(func.count(AuditLog.id))).scalar_one(),
        "active_model_version": inference_engine.active_model_version,
        "model_loaded": inference_engine.is_loaded,
    }


@admin_router.get("/users")
def admin_list_users(
    search: str | None = None,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    stmt = select(User).order_by(User.created_at.desc())
    if search:
        pattern = f"%{search.strip()}%"
        stmt = stmt.where((User.email.ilike(pattern)) | (User.full_name.ilike(pattern)) | (User.operator_code.ilike(pattern)))
    return [serialize_user(u) for u in db.execute(stmt).scalars().all()]


@admin_router.get("/users/{user_id}")
def admin_get_user(
    user_id: str,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(status_code=404, detail="User not found.")
    return serialize_user(u)


class AdminUserStatusIn(BaseModel):
    is_active: bool


@admin_router.patch("/users/{user_id}/status")
def admin_update_user_status(
    user_id: str,
    payload: AdminUserStatusIn,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(status_code=404, detail="User not found.")
    if u.id == admin.id and not payload.is_active:
        raise HTTPException(status_code=400, detail="Administrators cannot deactivate their own active account.")
    u.is_active = payload.is_active
    append_audit_record(
        db,
        battery_serial="SYSTEM",
        operator_id=admin.operator_code,
        station_id="ADMIN",
        sop_version="auth-v1",
        assembly_step="User Status Change",
        detection_result=f"{u.email} set is_active={payload.is_active}",
        confidence_score=None,
        model_version="n/a",
        keyframe_hash=hashlib.sha256(f"status:{u.id}:{payload.is_active}".encode()).hexdigest(),
    )
    db.commit()
    db.refresh(u)
    return serialize_user(u)


class AdminUserRoleIn(BaseModel):
    role: str


@admin_router.patch("/users/{user_id}/role")
def admin_update_user_role(
    user_id: str,
    payload: AdminUserRoleIn,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(status_code=404, detail="User not found.")
    roles = ensure_default_roles(db)
    if payload.role not in roles:
        raise HTTPException(status_code=400, detail="Unsupported role.")
    u.role_id = roles[payload.role].id
    ensure_user_role_link(db, u.id, roles[payload.role].id, admin.id)
    append_audit_record(
        db,
        battery_serial="SYSTEM",
        operator_id=admin.operator_code,
        station_id="ADMIN",
        sop_version="auth-v1",
        assembly_step="User Role Change",
        detection_result=f"{u.email} assigned role={payload.role}",
        confidence_score=None,
        model_version="n/a",
        keyframe_hash=hashlib.sha256(f"role:{u.id}:{payload.role}".encode()).hexdigest(),
    )
    db.commit()
    db.refresh(u)
    return serialize_user(u)


@admin_router.get("/guests")
def admin_list_guest_activity(
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    rows = db.execute(select(GuestSession).order_by(GuestSession.created_at.desc()).limit(100)).scalars().all()
    return [
        {
            "id": g.id,
            "scans_count": g.scans_count,
            "temp_files_cleaned": g.temp_files_cleaned,
            "last_scan_at": g.last_scan_at.isoformat() if g.last_scan_at else None,
            "expires_at": g.expires_at.isoformat(),
            "created_at": g.created_at.isoformat(),
        }
        for g in rows
    ]


@admin_router.get("/inspections")
def admin_list_inspections(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    stmt = select(Inspection)
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.order_by(Inspection.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
    ).scalars().all()
    return {
        "items": [
            {
                "id": r.id,
                "owner_user_id": r.owner_user_id,
                "battery_serial": r.battery_serial,
                "model_version": r.model_version_name,
                "overall_status": r.overall_status,
                "polarity_status": r.polarity_status,
                "inference_ms": r.inference_ms,
                "detections_count": len(r.detections),
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@admin_router.get("/analytics")
def admin_analytics(_: User = Depends(require_admin), db: Session = Depends(get_db)) -> dict[str, Any]:
    inspections = db.execute(select(Inspection).order_by(Inspection.created_at.desc()).limit(500)).scalars().all()
    daily: dict[str, dict[str, int]] = defaultdict(lambda: {"passed": 0, "failed": 0, "hold": 0})
    for ins in inspections:
        day = ins.created_at.strftime("%Y-%m-%d")
        if ins.overall_status == "PASS":
            daily[day]["passed"] += 1
        elif ins.overall_status == "FAIL":
            daily[day]["failed"] += 1
        else:
            daily[day]["hold"] += 1
    return {
        "daily_inspections": [{"date": k, **v} for k, v in sorted(daily.items())],
        "total_inspections": len(inspections),
        "guest_scans_total": db.execute(select(func.coalesce(func.sum(GuestSession.scans_count), 0))).scalar_one(),
    }


@admin_router.get("/audit-logs")
def admin_audit_logs(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    stmt = select(AuditLog)
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.order_by(AuditLog.sequence_number.desc()).offset((page - 1) * page_size).limit(page_size)
    ).scalars().all()
    return {
        "items": [
            {
                "id": r.id,
                "sequence_number": r.sequence_number,
                "battery_serial": r.battery_serial,
                "operator_id": r.operator_id,
                "station_id": r.station_id,
                "assembly_step": r.assembly_step,
                "detection_result": r.detection_result,
                "previous_hash": r.previous_hash,
                "current_hash": r.current_hash,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "total": total,
    }


@admin_router.get("/roles")
def admin_list_roles(_: User = Depends(require_admin), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    ensure_default_roles(db)
    db.commit()
    roles = db.execute(select(Role).order_by(Role.name.asc())).scalars().all()
    perms = db.execute(select(Permission)).scalars().all()
    return [
        {
            "id": r.id,
            "name": r.name,
            "description": r.description,
            "permissions": sorted([p.code for p in r.permissions]) if r.permissions else [],
            "total_system_permissions": len(perms),
        }
        for r in roles
    ]


@admin_router.get("/workers")
def admin_list_workers(_: User = Depends(require_admin), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    rows = db.execute(select(WorkerDevice).order_by(WorkerDevice.device_code.asc())).scalars().all()
    return [
        {
            "id": w.id,
            "device_code": w.device_code,
            "name": w.name,
            "device_type": w.device_type,
            "status": w.status,
            "capabilities": w.capabilities,
            "last_heartbeat_at": w.last_heartbeat_at.isoformat() if w.last_heartbeat_at else None,
        }
        for w in rows
    ]
