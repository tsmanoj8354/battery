"""Integration tests exercising BattGuard Edge FastAPI REST endpoints and auth/RBAC enforcement."""

from __future__ import annotations

from collections.abc import Generator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from starlette.websockets import WebSocketDisconnect

from app.database.session import Base, get_db, get_db_optional
from app.main import app


@pytest.fixture()
def client(tmp_path: Path) -> Generator[TestClient, None, None]:
    db_file = tmp_path / "test_battguard.db"
    engine = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

    def override_get_db() -> Generator[Session, None, None]:
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_db_optional] = override_get_db
    with TestClient(app) as tc:
        yield tc
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


def _bootstrap_and_login(client: TestClient) -> str:
    status_resp = client.get("/api/auth/status")
    assert status_resp.status_code == 200
    assert status_resp.json()["bootstrap_required"] is True

    boot_resp = client.post(
        "/api/auth/bootstrap",
        json={
            "email": "admin@battguard.local",
            "full_name": "Lead Admin",
            "operator_code": "ADM-01",
            "password": "StrongTestPassword!99",
        },
    )
    assert boot_resp.status_code == 200
    token = boot_resp.json()["access_token"]
    assert isinstance(token, str) and len(token) > 10

    login_resp = client.post(
        "/api/auth/login",
        json={"email": "admin@battguard.local", "password": "StrongTestPassword!99"},
    )
    assert login_resp.status_code == 200
    return login_resp.json()["access_token"]


def test_health_endpoints(client: TestClient) -> None:
    for path in ("/health", "/api/health"):
        resp = client.get(path)
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["service"] == "battguard-edge-api"


def test_protected_routes_require_auth(client: TestClient) -> None:
    for path in (
        "/api/dashboard/summary",
        "/api/dashboard/analytics",
        "/api/stations",
        "/api/datasets",
        "/api/training/jobs",
        "/api/models",
        "/api/inspections",
        "/api/sop",
        "/api/alerts",
        "/api/audit",
        "/api/users",
    ):
        resp = client.get(path)
        assert resp.status_code == 401, f"Expected 401 for unauthenticated GET {path}"


def test_authenticated_end_to_end_read_and_session_flow(client: TestClient) -> None:
    token = _bootstrap_and_login(client)
    headers = {"Authorization": f"Bearer {token}"}

    summary = client.get("/api/dashboard/summary", headers=headers)
    assert summary.status_code == 200
    assert summary.json()["total_assemblies"] == 0

    analytics = client.get("/api/dashboard/analytics?days=14", headers=headers)
    assert analytics.status_code == 200
    assert analytics.json()["daily_verifications"] == []

    assert client.get("/api/stations", headers=headers).status_code == 200
    assert client.get("/api/datasets", headers=headers).status_code == 200
    assert client.get("/api/training/jobs", headers=headers).status_code == 200
    assert client.get("/api/models", headers=headers).status_code == 200
    assert client.get("/api/sop", headers=headers).status_code == 200
    assert client.get("/api/alerts", headers=headers).status_code == 200

    inspections = client.get("/api/inspections", headers=headers)
    assert inspections.status_code == 200
    assert inspections.json()["items"] == []

    audit = client.get("/api/audit", headers=headers)
    assert audit.status_code == 200
    assert audit.json()["total"] == 0

    verify = client.post("/api/audit/verify", headers=headers)
    assert verify.status_code == 200
    assert verify.json()["is_valid"] is True

    # Inspection session start/stop lifecycle
    started = client.post(
        "/api/inspection/start",
        headers=headers,
        json={"battery_serial": "BG-TEST-001", "station_code": "STN-A01"},
    )
    assert started.status_code == 200
    session_id = started.json()["session_id"]

    stopped = client.post(
        "/api/inspection/stop",
        headers=headers,
        json={"session_id": session_id},
    )
    assert stopped.status_code == 200
    assert stopped.json()["status"] == "stopped"


def test_rbac_blocks_technician_from_user_directory(client: TestClient) -> None:
    admin_token = _bootstrap_and_login(client)
    admin_headers = {"Authorization": f"Bearer {admin_token}"}

    created = client.post(
        "/api/users",
        headers=admin_headers,
        json={
            "email": "tech@battguard.local",
            "full_name": "Station Tech",
            "operator_code": "TEC-01",
            "password": "TechStrongPassword!1",
            "role": "Technician",
        },
    )
    assert created.status_code == 201

    tech_login = client.post(
        "/api/auth/login",
        json={"email": "tech@battguard.local", "password": "TechStrongPassword!1"},
    )
    assert tech_login.status_code == 200
    tech_headers = {"Authorization": f"Bearer {tech_login.json()['access_token']}"}

    assert client.get("/api/users", headers=tech_headers).status_code == 403
    assert client.get("/api/audit", headers=tech_headers).status_code == 403


def test_websocket_events_rejects_missing_token(client: TestClient) -> None:
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect("/ws/events"):
            pass
    assert exc_info.value.code == 4401
