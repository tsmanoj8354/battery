"""Acceptance tests covering the 10 auth, guest isolation, ownership, PDF, and admin RBAC requirements.

Note: These pytest fixtures use an isolated SQLite database, temporary storage paths, and a stubbed
inference_engine ONLY inside tests — production code never fabricates detections or auth responses.
"""

from __future__ import annotations

import io
from collections.abc import Generator
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings
from app.core.security import ensure_default_roles, ensure_user_role_link, hash_password
from app.database.session import Base, get_db, get_db_optional
from app.main import app
from app.models.entities import GuestSession, Inspection, Report, UploadedPhoto, User, VerificationRecord
from app.routers import auth_router, portal_router


def _make_valid_jpeg_bytes() -> bytes:
    img = np.full((64, 64, 3), 120, dtype=np.uint8)
    ok, buf = cv2.imencode(".jpg", img)
    assert ok
    return buf.tobytes()


class _StubInferenceEngine:
    is_loaded = True
    active_model_version = "pytest-yolo-v1"

    def predict(self, image_bgr: Any, conf_threshold: float) -> tuple[list[dict[str, Any]], float]:
        return (
            [
                {
                    "class_id": 0,
                    "class_name": "battery_cell",
                    "confidence": 0.96,
                    "bbox_xyxy_px": (5, 5, 55, 55),
                    "bbox_xyxy_norm": [0.08, 0.08, 0.86, 0.86],
                }
            ],
            12.5,
        )


@pytest.fixture()
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Generator[tuple[TestClient, sessionmaker[Session]], None, None]:
    db_file = tmp_path / "auth_portal.db"
    engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

    # Isolate all storage directories inside tmp_path
    monkeypatch.setattr(settings, "private_photos_dir", str(tmp_path / "private_photos"))
    monkeypatch.setattr(settings, "private_reports_dir", str(tmp_path / "private_reports"))
    monkeypatch.setattr(settings, "guest_temp_dir", str(tmp_path / "guest_temp"))
    monkeypatch.setattr(settings, "admin_mfa_required", False)
    monkeypatch.setattr(portal_router, "inference_engine", _StubInferenceEngine())
    auth_router._auth_rate_buckets.clear()

    def override_get_db() -> Generator[Session, None, None]:
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_db_optional] = override_get_db
    with TestClient(app) as tc:
        yield tc, TestingSession
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


def _register_user(client: TestClient, email: str, name: str, password: str = "UserPass!12345") -> None:
    resp = client.post(
        "/api/auth/register",
        json={
            "full_name": name,
            "email": email,
            "password": password,
            "confirm_password": password,
            "organization": "Aero Lab",
            "employee_id": "EMP-42",
            "accept_terms": True,
        },
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["user"]["role"] == "User"


def _login_user(client: TestClient, email: str, password: str = "UserPass!12345") -> str:
    resp = client.post("/api/auth/login", json={"email": email, "password": password, "remember_me": True})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def _seed_admin(SessionFactory: sessionmaker[Session], email: str = "root@battguard.local", password: str = "AdminPass!12345") -> None:
    with SessionFactory() as db:
        roles = ensure_default_roles(db)
        admin_role = roles["Administrator"]
        user = User(
            email=email,
            full_name="Root Admin",
            operator_code="ADM-001",
            password_hash=hash_password(password),
            role_id=admin_role.id,
            is_active=True,
        )
        db.add(user)
        db.flush()
        ensure_user_role_link(db, user.id, admin_role.id, user.id)
        db.commit()


def test_1_and_10_guest_scan_is_isolated_from_user_records(env: tuple[TestClient, sessionmaker[Session]]) -> None:
    client, SessionFactory = env
    jpg = _make_valid_jpeg_bytes()

    resp = client.post(
        "/api/public/scan",
        files={"file": ("guest.jpg", io.BytesIO(jpg), "image/jpeg")},
        data={"battery_serial": "GUEST-001"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["guest_mode"] is True
    assert body["saved_to_account"] is False
    assert isinstance(body["guest_claim_token"], str) and len(body["guest_claim_token"]) > 20
    assert body["retention_minutes"] == settings.guest_temp_retention_minutes
    guest_session_token = body["guest_session_token"]

    # Repeat guest scan with same token reuses the single anonymized GuestSession
    resp2 = client.post(
        "/api/public/scan",
        files={"file": ("guest2.jpg", io.BytesIO(jpg), "image/jpeg")},
        data={"battery_serial": "GUEST-002", "guest_session_token": guest_session_token},
    )
    assert resp2.status_code == 200, resp2.text
    body2 = resp2.json()
    assert body2["guest_session_token"] == guest_session_token
    assert body2["saved_to_account"] is False

    # Verify zero user accounts, inspections, photos, or reports were created
    with SessionFactory() as db:
        assert db.query(User).count() == 0
        assert db.query(Inspection).count() == 0
        assert db.query(UploadedPhoto).count() == 0
        assert db.query(Report).count() == 0
        gs = db.query(GuestSession).one()
        assert gs.scans_count == 2
        assert gs.temp_files_cleaned is False

    # Explicit discard removes the temporary guest image immediately
    guest_temp_dir = Path(settings.guest_temp_dir)
    files_before_discard = [p for p in guest_temp_dir.rglob("*") if p.is_file()]
    assert len(files_before_discard) == 2

    discard_resp = client.post(
        "/api/public/discard",
        json={"guest_claim_token": body2["guest_claim_token"]},
    )
    assert discard_resp.status_code == 200, discard_resp.text
    assert discard_resp.json() == {"discarded": True}

    files_after_discard = [p for p in guest_temp_dir.rglob("*") if p.is_file()]
    assert len(files_after_discard) == 1


def test_2_and_3_registration_persists_user_and_login_succeeds(env: tuple[TestClient, sessionmaker[Session]]) -> None:
    client, SessionFactory = env
    _register_user(client, "alice@aero.local", "Alice Vance")

    # Duplicate email prevented
    dup = client.post(
        "/api/auth/register",
        json={
            "full_name": "Alice Duplicate",
            "email": "alice@aero.local",
            "password": "UserPass!12345",
            "confirm_password": "UserPass!12345",
            "accept_terms": True,
        },
    )
    assert dup.status_code == 409

    with SessionFactory() as db:
        user = db.query(User).filter(User.email == "alice@aero.local").one()
        assert user.password_hash != "UserPass!12345"
        assert user.role.name == "User"

    token = _login_user(client, "alice@aero.local")
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["email"] == "alice@aero.local"
    assert me.json()["role"] == "User"


def test_4_5_6_and_7_authenticated_scan_pdf_and_user_isolation(env: tuple[TestClient, sessionmaker[Session]]) -> None:
    client, _ = env
    _register_user(client, "usera@aero.local", "User A")
    _register_user(client, "userb@aero.local", "User B")

    token_a = _login_user(client, "usera@aero.local")
    token_b = _login_user(client, "userb@aero.local")
    headers_a = {"Authorization": f"Bearer {token_a}"}
    headers_b = {"Authorization": f"Bearer {token_b}"}

    # Test 4: Authenticated scan saves photo, inspection, and PDF report under User A
    jpg = _make_valid_jpeg_bytes()
    scan = client.post(
        "/api/user/scan",
        headers=headers_a,
        files={"file": ("pack_a.jpg", io.BytesIO(jpg), "image/jpeg")},
        data={"battery_serial": "BATT-USER-A"},
    )
    assert scan.status_code == 200, scan.text
    data_a = scan.json()
    assert data_a["saved_to_account"] is True
    inspection_id = data_a["id"]
    photo_id = data_a["photo_id"]
    report_id = data_a["report_id"]

    # Test 5: User A sees their records; User B sees none
    insp_a = client.get("/api/user/inspections", headers=headers_a)
    assert insp_a.status_code == 200 and insp_a.json()["total"] == 1
    assert insp_a.json()["items"][0]["report_id"] == report_id
    assert client.get("/api/user/inspections", headers=headers_b).json()["total"] == 0

    assert len(client.get("/api/user/photos", headers=headers_a).json()) == 1
    assert len(client.get("/api/user/photos", headers=headers_b).json()) == 0
    assert len(client.get("/api/user/reports", headers=headers_a).json()) == 1
    assert len(client.get("/api/user/reports", headers=headers_b).json()) == 0

    # Test 6: Real PDF report download returns valid %PDF- bytes
    pdf_resp = client.get(f"/api/user/reports/{report_id}/download", headers=headers_a)
    assert pdf_resp.status_code == 200
    assert pdf_resp.headers["content-type"].startswith("application/pdf")
    assert pdf_resp.content.startswith(b"%PDF-")

    # Test 7: User B cannot access User A's inspection, private photo, or PDF report
    assert client.get(f"/api/user/inspections/{inspection_id}", headers=headers_b).status_code == 404
    assert client.get(f"/api/user/photos/{photo_id}/file", headers=headers_b).status_code == 404
    assert client.delete(f"/api/user/photos/{photo_id}", headers=headers_b).status_code == 404
    assert client.get(f"/api/user/reports/{report_id}/download", headers=headers_b).status_code == 404

    # Explicit guest scan claim flow
    guest = client.post(
        "/api/public/scan",
        files={"file": ("guest_claim.jpg", io.BytesIO(jpg), "image/jpeg")},
        data={"battery_serial": "GUEST-CLAIM"},
    )
    assert guest.status_code == 200
    claim_tok = guest.json()["guest_claim_token"]

    # Rejects without confirm_save=True
    denied_claim = client.post(
        "/api/user/claim-guest-scan",
        headers=headers_b,
        json={"guest_claim_token": claim_tok, "confirm_save": False},
    )
    assert denied_claim.status_code == 400

    # Succeeds when explicitly confirmed
    ok_claim = client.post(
        "/api/user/claim-guest-scan",
        headers=headers_b,
        json={"guest_claim_token": claim_tok, "battery_serial": "CLAIMED-B1", "confirm_save": True},
    )
    assert ok_claim.status_code == 200, ok_claim.text
    assert ok_claim.json()["saved_to_account"] is True
    assert client.get("/api/user/inspections", headers=headers_b).json()["total"] == 1


def test_8_and_9_admin_login_audit_and_normal_user_blocked(env: tuple[TestClient, sessionmaker[Session]]) -> None:
    client, _ = env
    _seed_admin(env[1])
    _register_user(client, "normal@aero.local", "Normal User")

    # Test 9: Normal user blocked on /api/auth/admin-login and /api/admin/*
    denied_login = client.post(
        "/api/auth/admin-login",
        json={"email": "normal@aero.local", "password": "UserPass!12345"},
    )
    assert denied_login.status_code == 403

    user_token = _login_user(client, "normal@aero.local")
    for path in ("/api/admin/dashboard", "/api/admin/users", "/api/admin/guests", "/api/admin/inspections", "/api/admin/audit-logs"):
        assert client.get(path, headers={"Authorization": f"Bearer {user_token}"}).status_code == 403

    # Test 8: Admin login succeeds and logs an audit entry
    admin_resp = client.post(
        "/api/auth/admin-login",
        json={"email": "root@battguard.local", "password": "AdminPass!12345"},
    )
    assert admin_resp.status_code == 200, admin_resp.text
    admin_headers = {"Authorization": f"Bearer {admin_resp.json()['access_token']}"}

    dash = client.get("/api/admin/dashboard", headers=admin_headers)
    assert dash.status_code == 200
    assert dash.json()["total_users"] == 2

    audits = client.get("/api/admin/audit-logs", headers=admin_headers)
    assert audits.status_code == 200
    steps = [item["assembly_step"] for item in audits.json()["items"]]
    assert "Admin Login Success" in steps
    assert "Admin Login Denied" in steps


def test_11_system_status_and_secure_worker_heartbeat(
    env: tuple[TestClient, sessionmaker[Session]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = env
    monkeypatch.setattr(settings, "worker_api_token", "test-worker-secret-token")

    # Verify /api/health/db, /api/ready, and /api/system/status return real live statuses and core table checks
    db_health = client.get("/api/health/db")
    assert db_health.status_code == 200
    db_body = db_health.json()
    assert db_body["connected"] is True
    assert db_body["status"] == "connected"
    assert db_body["missing_tables"] == []
    assert all(db_body["core_tables"][t] is True for t in ("users", "roles", "inspections", "uploaded_photos", "reports", "audit_logs"))

    ready_resp = client.get("/api/ready")
    assert ready_resp.status_code == 200
    assert ready_resp.json()["database"] == "connected"
    assert ready_resp.json()["ai_model_label"] == "MODEL NOT CONFIGURED"
    assert "migration_status" in ready_resp.json()
    assert ready_resp.json()["missing_tables"] == []

    sys_before = client.get("/api/system/status")
    assert sys_before.status_code == 200
    body_before = sys_before.json()
    assert body_before["api_label"] == "API ONLINE"
    assert body_before["database_label"] == "DATABASE CONNECTED"
    assert body_before["core_tables"]["users"] is True
    assert body_before["missing_tables"] == []
    assert body_before["ai_model_label"] == "MODEL NOT CONFIGURED"
    assert body_before["guest_storage_label"] == "GUEST STORAGE READY"
    assert body_before["ai_worker_label"] == "AI WORKER OFFLINE"
    assert "guest_active_temp_files" in body_before
    assert "guest_sessions_cleaned" in body_before

    # Unauthenticated / invalid worker heartbeat rejected
    assert (
        client.post(
            "/api/workers/heartbeat",
            json={"device_code": "GPU-01", "name": "Local RTX"},
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/workers/heartbeat",
            headers={"X-Worker-Token": "wrong-token"},
            json={"device_code": "GPU-01", "name": "Local RTX"},
        ).status_code
        == 401
    )

    # Valid worker heartbeat marks worker online
    hb = client.post(
        "/api/workers/heartbeat",
        headers={"X-Worker-Token": "test-worker-secret-token"},
        json={"device_code": "GPU-01", "name": "Local RTX", "capabilities": {"cuda": True}},
    )
    assert hb.status_code == 200
    assert hb.json()["status"] == "online"

    ws = client.get("/api/workers/status")
    assert ws.status_code == 200
    assert ws.json()["status_label"] == "AI WORKER ONLINE"
    assert ws.json()["online_count"] == 1

    sys_after = client.get("/api/system/status")
    assert sys_after.json()["ai_worker_label"] == "AI WORKER ONLINE"


def test_12_production_secret_key_and_neon_config(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core.config import Settings

    monkeypatch.delenv("SECRET_KEY", raising=False)
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)

    # Missing SECRET_KEY in production must fail fast
    with pytest.raises(ValueError, match="SECRET_KEY"):
        Settings(environment="production", _env_file=None)

    # Short SECRET_KEY (<32 chars) in production must fail fast
    with pytest.raises(ValueError, match="SECRET_KEY"):
        Settings(environment="production", SECRET_KEY="too-short", _env_file=None)

    # Default database_url must be empty (no silent localhost fallback)
    monkeypatch.delenv("noen_db", raising=False)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    unset_cfg = Settings(environment="production", SECRET_KEY="c" * 40, _env_file=None)
    assert unset_cfg.normalized_database_url == ""
    assert unset_cfg.database_config_status()["configured"] is False
    assert unset_cfg.database_config_status()["source_env"] == "unset"

    # Valid SECRET_KEY >= 32 chars succeeds, strips trailing slash, and enforces Neon SSL even if weakened
    prod_cfg = Settings(
        environment="production",
        SECRET_KEY="a" * 48,
        frontend_origin="https://battguard-edge-frontend.onrender.com/",
        database_url="postgresql://user:pass@ep-demo.us-east-2.aws.neon.tech/battguard_edge?sslmode=disable",
        cookie_samesite="none",
        cookie_secure=False,
        _env_file=None,
    )
    assert prod_cfg.jwt_secret_key == "a" * 48
    assert prod_cfg.cookie_secure is True
    assert prod_cfg.cors_origins == ["https://battguard-edge-frontend.onrender.com"]
    assert prod_cfg.normalized_database_url.startswith("postgresql+psycopg://")
    assert "sslmode=require" in prod_cfg.normalized_database_url
    status_info = prod_cfg.database_config_status()
    assert status_info["is_neon"] is True
    assert status_info["ssl_enforced"] is True
    assert "pass" not in str(status_info)
    assert "ep-demo" not in str(status_info)

    # Standard Render DATABASE_URL works when noen_db is unset
    monkeypatch.setenv("DATABASE_URL", "postgresql://other:other@ep-render.us-east-2.aws.neon.tech/render_db")
    render_cfg = Settings(environment="production", SECRET_KEY="e" * 40, _env_file=None)
    assert render_cfg.normalized_database_url.startswith("postgresql+psycopg://other:other@ep-render")
    assert "sslmode=require" in render_cfg.normalized_database_url
    render_status = render_cfg.database_config_status()
    assert render_status["source_env"] == "DATABASE_URL"
    assert render_status["secret_presence"] == {
        "noen_db": "MISSING",
        "DATABASE_URL": "PRESENT",
        "effective_config": "PRESENT",
    }

    # Existing noen_db secret takes precedence over DATABASE_URL fallback
    monkeypatch.setenv("noen_db", "postgres://neon_user:neon_pw@ep-primary.us-east-2.aws.neon.tech/primary_db")
    noen_cfg = Settings(environment="production", SECRET_KEY="d" * 40, _env_file=None)
    assert noen_cfg.normalized_database_url.startswith("postgresql+psycopg://neon_user:neon_pw@ep-primary")
    assert "sslmode=require" in noen_cfg.normalized_database_url
    assert noen_cfg.database_config_status()["source_env"] == "noen_db"
    assert noen_cfg.database_config_status()["secret_presence"]["noen_db"] == "PRESENT"

    # Backward-compatible JWT_SECRET_KEY alias >= 32 chars also succeeds
    alias_cfg = Settings(environment="production", JWT_SECRET_KEY="b" * 40, _env_file=None)
    assert alias_cfg.jwt_secret_key == "b" * 40


def test_13_production_blocks_public_admin_bootstrap(
    env: tuple[TestClient, sessionmaker[Session]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = env
    monkeypatch.setattr(settings, "environment", "production")
    monkeypatch.setattr(settings, "allow_public_admin_bootstrap", False)

    status = client.get("/api/auth/status")
    assert status.status_code == 200
    assert status.json()["public_admin_bootstrap_enabled"] is False

    resp = client.post(
        "/api/auth/bootstrap",
        json={
            "email": "attacker@battguard.local",
            "full_name": "Unauthorized Admin",
            "operator_code": "BAD-01",
            "password": "StrongPassword!12345",
        },
    )
    assert resp.status_code == 403


def test_14_legacy_inspections_endpoint_enforces_user_privacy(
    env: tuple[TestClient, sessionmaker[Session]],
) -> None:
    client, SessionFactory = env
    _seed_admin(SessionFactory)
    _register_user(client, "alice@aero.local", "Alice")
    _register_user(client, "bob@aero.local", "Bob")

    token_alice = _login_user(client, "alice@aero.local")
    token_bob = _login_user(client, "bob@aero.local")
    me_alice = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token_alice}"}).json()
    me_bob = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token_bob}"}).json()

    with SessionFactory() as db:
        db.add(
            VerificationRecord(
                battery_serial="PRIV-ALICE-01",
                operator_id=me_alice["operator_code"],
                station_code="PORTAL",
                sop_version="SOP-BG-2.1",
                step_number=1,
                model_version="pytest-yolo-v1",
                overall_status="PASS",
                detections_count=1,
            )
        )
        db.add(
            VerificationRecord(
                battery_serial="PRIV-BOB-01",
                operator_id=me_bob["operator_code"],
                station_code="PORTAL",
                sop_version="SOP-BG-2.1",
                step_number=1,
                model_version="pytest-yolo-v1",
                overall_status="FAIL",
                detections_count=0,
            )
        )
        db.commit()

    alice_list = client.get("/api/inspections", headers={"Authorization": f"Bearer {token_alice}"})
    assert alice_list.status_code == 200
    assert [r["battery_serial"] for r in alice_list.json()["items"]] == ["PRIV-ALICE-01"]

    bob_list = client.get("/api/inspections", headers={"Authorization": f"Bearer {token_bob}"})
    assert bob_list.status_code == 200
    assert [r["battery_serial"] for r in bob_list.json()["items"]] == ["PRIV-BOB-01"]

    admin_token = client.post(
        "/api/auth/admin-login",
        json={"email": "root@battguard.local", "password": "AdminPass!12345"},
    ).json()["access_token"]
    admin_list = client.get("/api/inspections", headers={"Authorization": f"Bearer {admin_token}"})
    assert admin_list.status_code == 200
    assert sorted(r["battery_serial"] for r in admin_list.json()["items"]) == ["PRIV-ALICE-01", "PRIV-BOB-01"]

