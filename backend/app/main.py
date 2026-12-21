"""Main FastAPI application entry point with REST endpoints, WebSocket streaming, CORS, rate limiting, and security headers."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import re
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import redis.asyncio as aioredis
from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, inspect as sa_inspect, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.ai.inference_engine import inference_engine, is_defect_class
from app.audit.hash_chain import append_audit_record, verify_audit_chain
from app.core.config import settings
from app.core.security import (
    create_access_token,
    ensure_default_roles,
    ensure_user_role_link,
    get_current_user,
    get_user_permissions,
    hash_password,
    require_permissions,
    validate_password_strength,
    verify_password,
)
from jose import JWTError, jwt
from app.database.session import SessionLocal, engine_init_error, get_db, get_db_optional
from app.models.entities import (
    Alert,
    AuditLog,
    BatteryUnit,
    Dataset,
    DatasetImage,
    DatasetVersion,
    Deployment,
    Detection,
    GuestSession,
    Inspection,
    ModelVersion,
    SopDefinition,
    Station,
    TrainingJob,
    TrainingMetric,
    User,
    VerificationRecord,
    WorkerDevice,
)
from app.routers.auth_router import router as auth_router, serialize_user as _serialize_user
from app.routers.portal_router import admin_router, public_router, user_router
from app.services.dataset_service import extract_and_validate_dataset_zip
from app.services.storage_service import (
    cleanup_expired_guest_files,
    get_guest_storage_status,
    validate_image_upload,
)
from app.vision.aruco_orientation import ArUcoFixtureCalibrator
from app.workers.tasks import train_yolo_task

logging.basicConfig(
    level=getattr(logging, (settings.log_level or "INFO").upper(), logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
logger = logging.getLogger("battguard.api")

_cleanup_task: asyncio.Task[None] | None = None


def _sweep_expired_guest_sessions(db: Session | None) -> int:
    """Marks expired anonymized guest sessions as cleaned in PostgreSQL."""
    if db is None:
        return 0
    try:
        now = datetime.now(timezone.utc)
        res = db.execute(
            update(GuestSession)
            .where(GuestSession.expires_at <= now, GuestSession.temp_files_cleaned.is_(False))
            .values(temp_files_cleaned=True)
        )
        db.commit()
        return int(res.rowcount or 0)
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        return 0


def _try_load_initial_model() -> None:
    """Loads configured env weights or active validated DB model version if present on disk."""
    try:
        if settings.default_onnx_model_path and Path(settings.default_onnx_model_path).is_file():
            inference_engine.load_onnx(settings.default_onnx_model_path, Path(settings.default_onnx_model_path).stem)
            return
        if settings.default_yolo_model_path and Path(settings.default_yolo_model_path).is_file():
            inference_engine.load_ultralytics(settings.default_yolo_model_path, Path(settings.default_yolo_model_path).stem)
            return
    except Exception as exc:
        logger.warning("Configured model failed to load at startup: %s", exc.__class__.__name__)
        return

    if SessionLocal is None:
        return
    db = SessionLocal()
    try:
        active = db.execute(
            select(ModelVersion)
            .where(
                ModelVersion.deployment_status == "active",
                ModelVersion.onnx_validated.is_(True),
                ModelVersion.onnx_path.is_not(None),
            )
            .order_by(ModelVersion.created_at.desc())
            .limit(1)
        ).scalar_one_or_none()
        if active and active.onnx_path and Path(active.onnx_path).is_file():
            inference_engine.load_onnx(active.onnx_path, active.version)
            logger.info("Loaded active ONNX model version from database: %s", active.version)
    except Exception as exc:
        logger.warning("Database active model auto-load skipped: %s", exc.__class__.__name__)
    finally:
        db.close()


async def _periodic_guest_cleanup_loop() -> None:
    interval = max(60, int(settings.guest_cleanup_interval_seconds))
    while True:
        await asyncio.sleep(interval)
        try:
            cleanup_expired_guest_files()
        except Exception as exc:
            logger.warning("Background guest temp file cleanup error: %s", exc.__class__.__name__)
        if SessionLocal is not None:
            db = SessionLocal()
            try:
                _sweep_expired_guest_sessions(db)
            finally:
                db.close()


@asynccontextmanager
async def lifespan(_: FastAPI):
    global _main_event_loop, _cleanup_task
    _main_event_loop = asyncio.get_running_loop()
    try:
        settings.ensure_storage_dirs()
    except Exception as exc:
        logger.warning("Storage directory initialization failed: %s", exc.__class__.__name__)

    db_cfg = settings.database_config_status()
    if settings.is_production:
        if not settings.cors_origins:
            logger.warning("FRONTEND_ORIGIN / ALLOWED_ORIGINS is empty in production — browser CORS requests will be blocked.")
        if not db_cfg["configured"] or db_cfg["points_to_localhost"]:
            logger.warning("Database secret 'DATABASE_URL' (or 'noen_db') is missing or points to localhost in production.")

    # Safe startup database check (runs real SELECT 1 + core table verification; never logs credentials)
    startup_db_session: Session | None = None
    try:
        if SessionLocal is not None:
            startup_db_session = SessionLocal()
        startup_db = _inspect_database_health(startup_db_session)
    finally:
        if startup_db_session is not None:
            startup_db_session.close()
    core_verified = sum(1 for ok in startup_db["core_tables"].values() if ok)
    core_total = len(startup_db["core_tables"])
    logger.info(
        "Database startup check: status=%s source=%s neon=%s ssl_enforced=%s migration=%s core_tables=%d/%d",
        startup_db["status"],
        db_cfg["source_env"],
        db_cfg["is_neon"],
        db_cfg["ssl_enforced"],
        startup_db["migration_status"],
        core_verified,
        core_total,
    )
    if startup_db["connected"] and startup_db["missing_tables"]:
        logger.warning(
            "Database connected, but missing required core table(s): %s (run 'alembic upgrade head').",
            ", ".join(startup_db["missing_tables"]),
        )
    elif not startup_db["connected"] and startup_db["error"]:
        logger.warning("Database startup check failed: %s", startup_db["error"])

    _try_load_initial_model()
    logger.info(
        "BattGuard Edge API started (env=%s, cors_origins=%d, db_status=%s, model_loaded=%s, redis_configured=%s)",
        settings.environment,
        len(settings.cors_origins),
        startup_db["status"],
        inference_engine.is_loaded,
        settings.is_redis_configured,
    )
    _cleanup_task = asyncio.create_task(_periodic_guest_cleanup_loop())
    try:
        yield
    finally:
        if _cleanup_task is not None:
            _cleanup_task.cancel()
            try:
                await _cleanup_task
            except asyncio.CancelledError:
                pass
            _cleanup_task = None


app = FastAPI(
    title="BattGuard Edge API",
    version="1.0.0",
    description="Offline Vision-Based Aerospace Battery Assembly & Maintenance Verification API",
    lifespan=lifespan,
)

app.include_router(auth_router)
app.include_router(public_router)
app.include_router(user_router)
app.include_router(admin_router)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Requested-With", "X-Worker-Token", "Accept", "Origin", "Cache-Control"],
    expose_headers=["Content-Disposition"],
)

calibrator = ArUcoFixtureCalibrator(settings.aruco_dict)
_rate_buckets: dict[str, deque[float]] = defaultdict(deque)
_public_scan_rate_buckets: dict[str, deque[float]] = defaultdict(deque)
_active_inspection_sessions: dict[str, dict[str, Any]] = {}
_main_event_loop: asyncio.AbstractEventLoop | None = None


class EventBroadcaster:
    """In-process WebSocket fan-out for real-time dashboard synchronization."""

    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._clients.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self._clients.discard(ws)

    async def publish(self, event: str, payload: dict[str, Any] | None = None) -> None:
        if not self._clients:
            return
        message = json.dumps(
            {
                "event": event,
                "payload": payload or {},
                "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            }
        )
        stale: list[WebSocket] = []
        for ws in list(self._clients):
            try:
                await ws.send_text(message)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self._clients.discard(ws)


event_broadcaster = EventBroadcaster()


def broadcast_event(event: str, payload: dict[str, Any] | None = None) -> None:
    """Thread-safe fire-and-forget broadcast usable from both sync and async routes."""
    try:
        loop = asyncio.get_running_loop()
        loop.create_task(event_broadcaster.publish(event, payload))
        return
    except RuntimeError:
        pass
    if _main_event_loop and _main_event_loop.is_running():
        asyncio.run_coroutine_threadsafe(event_broadcaster.publish(event, payload), _main_event_loop)


def _extract_client_ip(request: Request) -> str:
    fwd = request.headers.get("X-Forwarded-For", "")
    if fwd:
        first = fwd.split(",")[0].strip()
        if first and re.match(r"^[0-9A-Fa-f:\.]{3,45}$", first):
            return first
    return request.client.host if request.client else "unknown"


@app.middleware("http")
async def security_and_rate_limit_middleware(request: Request, call_next):
    # Exempt lightweight liveness probes from rate limiting so Render health checks never trip 429
    if request.url.path not in ("/health", "/api/health"):
        client_ip = _extract_client_ip(request)
        now = time.monotonic()
        if len(_rate_buckets) > 2000:
            stale_keys = [k for k, b in _rate_buckets.items() if not b or now - b[-1] > 60.0]
            for k in stale_keys:
                _rate_buckets.pop(k, None)
        bucket = _rate_buckets[client_ip]
        while bucket and now - bucket[0] > 60.0:
            bucket.popleft()
        if len(bucket) >= settings.rate_limit_per_minute:
            return Response(content='{"detail":"Rate limit exceeded"}', status_code=429, media_type="application/json")
        bucket.append(now)

        if request.url.path == "/api/public/scan" and request.method == "POST":
            if len(_public_scan_rate_buckets) > 2000:
                stale_pub = [k for k, b in _public_scan_rate_buckets.items() if not b or now - b[-1] > 60.0]
                for k in stale_pub:
                    _public_scan_rate_buckets.pop(k, None)
            pub_bucket = _public_scan_rate_buckets[client_ip]
            while pub_bucket and now - pub_bucket[0] > 60.0:
                pub_bucket.popleft()
            if len(pub_bucket) >= settings.public_scan_rate_limit_per_minute:
                return Response(
                    content='{"detail":"Public scan rate limit exceeded. Please wait a moment and try again."}',
                    status_code=429,
                    media_type="application/json",
                )
            pub_bucket.append(now)

    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(self)"
    return response


# ----------------------- Health & Readiness -----------------------

# Core tables required for auth, roles, inspections, inspection images (uploaded_photos), reports, and audit logs.
REQUIRED_CORE_TABLES: tuple[str, ...] = (
    "users",
    "roles",
    "inspections",
    "uploaded_photos",
    "reports",
    "audit_logs",
)


def _inspect_database_health(db: Session | None) -> dict[str, Any]:
    """Runs SELECT 1 and checks required core tables + Alembic state without exposing credentials."""
    db_cfg = settings.database_config_status()
    empty_tables = {name: False for name in REQUIRED_CORE_TABLES}
    if db is None:
        return {
            "connected": False,
            "status": "disconnected",
            "migration_status": "unavailable",
            "core_tables": empty_tables,
            "missing_tables": list(REQUIRED_CORE_TABLES),
            "total_tables": 0,
            "error": engine_init_error or "Database secret 'noen_db' (or DATABASE_URL) is not configured.",
            "database_config": db_cfg,
        }
    try:
        db.execute(text("SELECT 1"))
    except Exception as exc:
        try:
            db.rollback()
        except Exception:
            pass
        return {
            "connected": False,
            "status": "disconnected",
            "migration_status": "unavailable",
            "core_tables": empty_tables,
            "missing_tables": list(REQUIRED_CORE_TABLES),
            "total_tables": 0,
            "error": f"PostgreSQL unavailable: {exc.__class__.__name__}",
            "database_config": db_cfg,
        }

    mig_status = "unknown"
    core_tables = dict(empty_tables)
    total_tables = 0
    try:
        conn = db.connection()
        inspector = sa_inspect(conn)
        tables = set(inspector.get_table_names())
        total_tables = len(tables)
        core_tables = {name: (name in tables) for name in REQUIRED_CORE_TABLES}
        if "alembic_version" not in tables:
            # SQLite unit tests call Base.metadata.create_all directly without alembic_version
            mig_status = "schema_present_unversioned" if "users" in tables else "uninitialized"
        else:
            current_rev = conn.execute(text("SELECT version_num FROM alembic_version LIMIT 1")).scalar()
            head_rev: str | None = None
            try:
                from alembic.config import Config
                from alembic.script import ScriptDirectory

                ini_path = Path(__file__).resolve().parents[1] / "alembic.ini"
                if ini_path.is_file():
                    alembic_cfg = Config(str(ini_path))
                    alembic_cfg.set_main_option("script_location", str(ini_path.parent / "alembic"))
                    head_rev = ScriptDirectory.from_config(alembic_cfg).get_current_head()
            except Exception:
                head_rev = None

            if current_rev and head_rev:
                mig_status = "current" if current_rev == head_rev else "out_of_date"
            elif current_rev:
                mig_status = "applied"
            else:
                mig_status = "uninitialized"
    except Exception:
        mig_status = "unknown"

    missing_tables = [name for name, present in core_tables.items() if not present]
    return {
        "connected": True,
        "status": "connected",
        "migration_status": mig_status,
        "core_tables": core_tables,
        "missing_tables": missing_tables,
        "total_tables": total_tables,
        "error": None,
        "database_config": db_cfg,
    }


def _check_database_and_migrations(db: Session | None) -> tuple[bool, str, str | None]:
    """Compatibility wrapper returning (db_ok, migration_status, error)."""
    info = _inspect_database_health(db)
    return bool(info["connected"]), str(info["migration_status"]), info["error"]


@app.get("/health/db")
@app.get("/api/health/db")
def health_db(db: Session | None = Depends(get_db_optional)) -> JSONResponse:
    """Real Neon PostgreSQL SELECT 1 and core table verification check (zero credentials exposed)."""
    info = _inspect_database_health(db)
    healthy = bool(info["connected"]) and len(info["missing_tables"]) == 0
    return JSONResponse(status_code=200 if healthy else 503, content=info)


@app.get("/health")
@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "battguard-edge-api",
        "version": app.version,
        "environment": settings.environment,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


@app.get("/ready")
@app.get("/api/ready")
async def ready(db: Session | None = Depends(get_db_optional)) -> JSONResponse:
    details: list[str] = []
    db_info = _inspect_database_health(db)
    db_ok = bool(db_info["connected"])
    migration_status = str(db_info["migration_status"])
    db_err = db_info["error"]
    missing_tables = list(db_info["missing_tables"])
    db_status = "connected" if db_ok else "disconnected"
    if db_err:
        details.append(db_err)
    elif migration_status == "uninitialized":
        details.append("Database connected, but Alembic migrations have not been applied yet (run alembic upgrade head).")
    elif migration_status == "out_of_date":
        details.append("Database connected, but Alembic migrations are behind head (run alembic upgrade head).")
    if db_ok and missing_tables:
        details.append(f"Missing required core database table(s): {', '.join(missing_tables)}.")

    if not settings.is_redis_configured:
        redis_status = "not_configured"
    else:
        redis_status = "disconnected"
        try:
            r = aioredis.from_url(settings.redis_url, socket_connect_timeout=1.5, socket_timeout=1.5)
            await r.ping()
            await r.aclose()
            redis_status = "connected"
        except Exception as exc:
            details.append(f"Redis unavailable: {exc.__class__.__name__}")

    model_info = inference_engine.get_status()
    if not model_info["onnx_runtime_available"]:
        details.append("onnxruntime package not installed")
    if not model_info["loaded"]:
        details.append(model_info["detail"])

    cuda_ok = False
    try:
        import torch
        cuda_ok = bool(torch.cuda.is_available())
    except ImportError:
        pass

    storage_writable = False
    try:
        settings.ensure_storage_dirs()
        probe = Path(settings.storage_root) / f".write_probe_{uuid.uuid4().hex[:8]}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        storage_writable = True
    except Exception as exc:
        details.append(f"Storage not writable: {exc.__class__.__name__}")

    is_ready = db_ok and storage_writable and len(missing_tables) == 0
    payload = {
        "ready": is_ready,
        "database": db_status,
        "migration_status": migration_status,
        "core_tables": db_info["core_tables"],
        "missing_tables": missing_tables,
        "total_tables": db_info["total_tables"],
        "database_config": db_info["database_config"],
        "redis": redis_status,
        "celery_worker": "unknown" if redis_status == "connected" else redis_status,
        "yolo_model_loaded": bool(model_info["loaded"]),
        "ai_model_status": model_info["status"],
        "ai_model_label": model_info["label"],
        "active_model_version": model_info["active_model_version"],
        "onnx_runtime_available": bool(model_info["onnx_runtime_available"]),
        "ultralytics_available": bool(model_info["ultralytics_available"]),
        "cuda_available": cuda_ok,
        "storage_writable": storage_writable,
        "cors_origins_configured": len(settings.cors_origins),
        "details": details,
    }
    return JSONResponse(status_code=200 if is_ready else 503, content=payload)


def _compute_workers_status(db: Session | None) -> dict[str, Any]:
    if db is None:
        return {"online_count": 0, "total_count": 0, "workers": [], "database_error": True}
    now = datetime.now(timezone.utc)
    try:
        rows = db.execute(select(WorkerDevice).order_by(WorkerDevice.device_code.asc())).scalars().all()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        return {"online_count": 0, "total_count": 0, "workers": [], "database_error": True}

    workers_out: list[dict[str, Any]] = []
    online_count = 0
    for w in rows:
        hb = w.last_heartbeat_at
        if hb is not None and hb.tzinfo is None:
            hb = hb.replace(tzinfo=timezone.utc)
        age_sec = (now - hb).total_seconds() if hb else None
        is_online = age_sec is not None and age_sec <= settings.worker_offline_after_seconds
        if is_online:
            online_count += 1
        workers_out.append(
            {
                "id": w.id,
                "device_code": w.device_code,
                "name": w.name,
                "device_type": w.device_type,
                "status": "online" if is_online else "offline",
                "capabilities": w.capabilities,
                "last_heartbeat_at": hb.isoformat() if hb else None,
            }
        )
    return {"online_count": online_count, "total_count": len(workers_out), "workers": workers_out, "database_error": False}


@app.get("/api/system/status")
async def system_status(db: Session | None = Depends(get_db_optional)) -> dict[str, Any]:
    details: list[str] = []
    db_info = _inspect_database_health(db)
    db_ok = bool(db_info["connected"])
    migration_status = str(db_info["migration_status"])
    db_err = db_info["error"]
    missing_tables = list(db_info["missing_tables"])
    if db_err:
        details.append(db_err)
    elif migration_status in ("uninitialized", "out_of_date"):
        details.append(f"Alembic migration status: {migration_status}. Run 'alembic upgrade head' on backend.")
    if db_ok and missing_tables:
        details.append(f"Missing required core database table(s): {', '.join(missing_tables)}.")

    if settings.is_production and not settings.cors_origins:
        details.append("FRONTEND_ORIGIN is not configured on backend; browser requests from Render Static Site will be blocked by CORS.")

    guest_info = get_guest_storage_status()
    guest_storage_ok = bool(guest_info["ready"])
    guest_cleaned = int(guest_info["expired_files_removed"])
    sessions_cleaned = _sweep_expired_guest_sessions(db) if db_ok else 0
    if guest_info["error"]:
        details.append(str(guest_info["error"]))

    worker_info = _compute_workers_status(db) if db_ok else {"online_count": 0, "total_count": 0, "workers": [], "database_error": True}
    worker_online = worker_info["online_count"] > 0

    model_info = inference_engine.get_status()
    model_ready = bool(model_info["loaded"])
    if not model_ready:
        details.append(str(model_info["detail"]))
    if not worker_online:
        details.append("No local AI GPU worker has sent a recent heartbeat.")

    return {
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "api_label": "API ONLINE",
        "database_label": "DATABASE CONNECTED" if db_ok else "DATABASE DISCONNECTED",
        "ai_model_label": model_info["label"],
        "ai_model_status": model_info["status"],
        "ai_model_detail": model_info["detail"],
        "ai_worker_label": "AI WORKER ONLINE" if worker_online else "AI WORKER OFFLINE",
        "guest_storage_label": "GUEST STORAGE READY" if guest_storage_ok else "GUEST STORAGE ERROR",
        "database_connected": db_ok,
        "migration_status": migration_status,
        "core_tables": db_info["core_tables"],
        "missing_tables": missing_tables,
        "total_tables": db_info["total_tables"],
        "database_config": db_info["database_config"],
        "ai_model_ready": model_ready,
        "active_model_version": model_info["active_model_version"],
        "onnx_runtime_available": bool(model_info["onnx_runtime_available"]),
        "ultralytics_available": bool(model_info["ultralytics_available"]),
        "ai_worker_online": worker_online,
        "workers_online_count": worker_info["online_count"],
        "workers_total_count": worker_info["total_count"],
        "guest_storage_ready": guest_storage_ok,
        "guest_temp_retention_minutes": settings.guest_temp_retention_minutes,
        "guest_expired_cleaned": guest_cleaned,
        "guest_sessions_cleaned": sessions_cleaned,
        "guest_active_temp_files": int(guest_info["active_temp_files"]),
        "worker_token_configured": bool(settings.worker_api_token),
        "cors_origins_configured": len(settings.cors_origins),
        "redis_status": "configured" if settings.is_redis_configured else "not_configured",
        "details": details,
    }


@app.get("/api/workers/status")
def workers_status(db: Session | None = Depends(get_db_optional)) -> dict[str, Any]:
    info = _compute_workers_status(db)
    return {
        "status_label": (
            "DATABASE DISCONNECTED"
            if info["database_error"]
            else ("AI WORKER ONLINE" if info["online_count"] > 0 else "AI WORKER OFFLINE")
        ),
        "online_count": info["online_count"],
        "total_count": info["total_count"],
        "workers": info["workers"],
        "database_error": info["database_error"],
    }


class WorkerHeartbeatIn(BaseModel):
    device_code: str = Field(min_length=2, max_length=64)
    name: str = Field(min_length=2, max_length=160)
    device_type: str = Field(default="local-gpu", max_length=64)
    capabilities: dict[str, Any] = Field(default_factory=dict)


@app.post("/api/workers/heartbeat")
def worker_heartbeat(
    payload: WorkerHeartbeatIn,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if not settings.worker_api_token:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="WORKER_API_TOKEN is not configured on the backend server.",
        )
    supplied = request.headers.get("X-Worker-Token", "")
    if not supplied or not hmac.compare_digest(supplied, settings.worker_api_token):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid worker authentication token.")

    now = datetime.now(timezone.utc)
    worker = db.execute(select(WorkerDevice).where(WorkerDevice.device_code == payload.device_code)).scalar_one_or_none()
    if not worker:
        worker = WorkerDevice(
            device_code=payload.device_code.strip(),
            name=payload.name.strip(),
            device_type=payload.device_type.strip(),
            status="online",
            capabilities=payload.capabilities,
            last_heartbeat_at=now,
        )
        db.add(worker)
    else:
        worker.name = payload.name.strip()
        worker.device_type = payload.device_type.strip()
        worker.status = "online"
        worker.capabilities = payload.capabilities
        worker.last_heartbeat_at = now
    db.commit()
    return {"device_code": worker.device_code, "status": "online", "last_heartbeat_at": now.isoformat()}


# ----------------------- User Admin Schemas & Legacy Routes -----------------------

class BootstrapIn(BaseModel):
    email: EmailStr
    full_name: str = Field(min_length=2, max_length=160)
    operator_code: str = Field(min_length=2, max_length=40)
    password: str = Field(min_length=10, max_length=128)


class UserCreateIn(BootstrapIn):
    role: str


class UserPatchIn(BaseModel):
    role: str | None = None
    is_active: bool | None = None


@app.get("/api/users")
def list_users(
    _: User = Depends(require_permissions("users:manage")),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    users = db.execute(select(User).order_by(User.created_at.desc())).scalars().all()
    return [_serialize_user(u) for u in users]


@app.post("/api/users", status_code=201)
def create_user(
    payload: UserCreateIn,
    admin: User = Depends(require_permissions("users:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    email = payload.email.lower().strip()
    if db.execute(select(User).where(User.email == email)).scalar_one_or_none():
        raise HTTPException(status_code=409, detail="An account with this email address already exists.")
    pw_errors = validate_password_strength(payload.password)
    if pw_errors:
        raise HTTPException(status_code=400, detail=f"Password must include: {', '.join(pw_errors)}.")
    roles = ensure_default_roles(db)
    if payload.role not in roles:
        raise HTTPException(status_code=400, detail="Unsupported role.")
    user = User(
        email=email,
        full_name=payload.full_name.strip(),
        operator_code=payload.operator_code.strip().upper(),
        password_hash=hash_password(payload.password),
        role_id=roles[payload.role].id,
    )
    db.add(user)
    db.flush()
    ensure_user_role_link(db, user.id, roles[payload.role].id, admin.id)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="An account with this email or operator code already exists.") from exc
    db.refresh(user)
    return _serialize_user(user)


@app.patch("/api/users/{user_id}")
def update_user(
    user_id: str,
    payload: UserPatchIn,
    admin: User = Depends(require_permissions("users:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")
    if payload.role is not None:
        roles = ensure_default_roles(db)
        if payload.role not in roles:
            raise HTTPException(status_code=400, detail="Invalid role.")
        user.role_id = roles[payload.role].id
        ensure_user_role_link(db, user.id, roles[payload.role].id, admin.id)
    if payload.is_active is not None:
        if user.id == admin.id and not payload.is_active:
            raise HTTPException(status_code=400, detail="Administrators cannot deactivate their own active account.")
        user.is_active = payload.is_active
    db.commit()
    db.refresh(user)
    return _serialize_user(user)


# ----------------------- Stations -----------------------

@app.get("/api/stations")
def list_stations(
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    stations = db.execute(select(Station).order_by(Station.code.asc())).scalars().all()
    return [
        {
            "id": s.id,
            "code": s.code,
            "name": s.name,
            "line": s.line,
            "is_active": s.is_active,
        }
        for s in stations
    ]


# ----------------------- Dashboard -----------------------

@app.get("/api/dashboard/summary")
def dashboard_summary(
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    total = db.execute(select(func.count(Inspection.id))).scalar_one()
    passed = db.execute(select(func.count(Inspection.id)).where(Inspection.overall_status == "PASS")).scalar_one()
    failed = db.execute(select(func.count(Inspection.id)).where(Inspection.overall_status == "FAIL")).scalar_one()
    hold = db.execute(select(func.count(Inspection.id)).where(Inspection.overall_status == "HOLD")).scalar_one()
    dets = db.execute(select(func.count(Detection.id))).scalar_one()
    avg_ms = db.execute(select(func.avg(Inspection.inference_ms))).scalar_one()
    open_alerts = db.execute(select(func.count(Alert.id)).where(Alert.acknowledged.is_(False))).scalar_one()
    audit_count = db.execute(select(func.count(AuditLog.id))).scalar_one()

    return {
        "total_assemblies": total,
        "successful_assemblies": passed,
        "failed_assemblies": failed,
        "hold_assemblies": hold,
        "components_detected": dets,
        "active_model_version": inference_engine.active_model_version,
        "model_available": inference_engine.is_loaded,
        "average_inspection_ms": round(float(avg_ms), 2) if avg_ms is not None else None,
        "open_alerts": open_alerts,
        "audit_record_count": audit_count,
    }


@app.get("/api/dashboard/analytics")
def dashboard_analytics(
    days: int = Query(default=14, ge=1, le=90),
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    inspections = db.execute(select(Inspection).order_by(Inspection.created_at.desc()).limit(500)).scalars().all()
    daily: dict[str, dict[str, int]] = defaultdict(lambda: {"passed": 0, "failed": 0, "hold": 0})
    hourly: dict[str, dict[str, int]] = defaultdict(lambda: {"count": 0, "passed": 0, "failed": 0})
    perf: dict[str, list[float]] = defaultdict(list)

    for ins in inspections:
        day_key = ins.created_at.strftime("%Y-%m-%d")
        hour_key = ins.created_at.strftime("%H:00")
        if ins.overall_status == "PASS":
            daily[day_key]["passed"] += 1
            hourly[hour_key]["passed"] += 1
        elif ins.overall_status == "FAIL":
            daily[day_key]["failed"] += 1
            hourly[hour_key]["failed"] += 1
        else:
            daily[day_key]["hold"] += 1
        hourly[hour_key]["count"] += 1
        perf[day_key].append(ins.inference_ms)

    err_rows = db.execute(
        select(Detection.verification_status, func.count(Detection.id))
        .where(Detection.verification_status != "VERIFIED")
        .group_by(Detection.verification_status)
    ).all()

    conf_by_day: dict[str, list[float]] = defaultdict(list)
    for ins in inspections:
        day_key = ins.created_at.strftime("%Y-%m-%d")
        for det in ins.detections:
            conf_by_day[day_key].append(det.confidence)

    return {
        "daily_verifications": [{"date": k, **v} for k, v in sorted(daily.items())],
        "hourly_activity": [{"hour": k, **v} for k, v in sorted(hourly.items())],
        "component_error_distribution": [{"error_type": r[0], "count": r[1]} for r in err_rows],
        "detection_performance": [
            {
                "date": k,
                "avg_confidence": round(sum(conf_by_day[k]) / len(conf_by_day[k]), 4) if conf_by_day[k] else 0.0,
                "avg_inference_ms": round(sum(v) / len(v), 2),
            }
            for k, v in sorted(perf.items())
        ],
    }


# ----------------------- Datasets -----------------------

@app.get("/api/datasets")
def list_datasets(_: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    versions = db.execute(select(DatasetVersion).order_by(DatasetVersion.created_at.desc())).scalars().all()
    return [
        {
            "id": dv.id,
            "name": dv.dataset.name,
            "version": dv.version,
            "description": dv.dataset.description,
            "image_count": dv.image_count,
            "annotated_count": dv.annotated_count,
            "invalid_count": dv.invalid_count,
            "duplicate_count": dv.duplicate_count,
            "train_split_pct": dv.train_split_pct,
            "val_split_pct": dv.val_split_pct,
            "test_split_pct": dv.test_split_pct,
            "storage_path": dv.storage_path,
            "status": dv.status,
            "classes": dv.classes,
            "validation_issues": dv.validation_issues,
            "created_at": dv.created_at.isoformat(),
        }
        for dv in versions
    ]


@app.post("/api/datasets/upload", status_code=201)
async def upload_dataset(
    file: UploadFile = File(...),
    name: str = Form(...),
    version: str = Form("v1.0"),
    train_split_pct: int = Form(70),
    val_split_pct: int = Form(20),
    test_split_pct: int = Form(10),
    user: User = Depends(require_permissions("datasets:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if not file.filename or not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="Only validated .zip dataset archives are supported.")
    if train_split_pct + val_split_pct + test_split_pct != 100:
        raise HTTPException(status_code=400, detail="Train/Val/Test split percentages must sum to 100.")

    settings.ensure_storage_dirs()
    max_bytes = settings.max_upload_mb * 1024 * 1024
    raw = await file.read()
    if len(raw) > max_bytes:
        raise HTTPException(status_code=413, detail=f"Upload exceeds {settings.max_upload_mb} MB limit.")

    version_clean = version.strip()
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$", version_clean):
        raise HTTPException(
            status_code=400,
            detail="Dataset version must be 1–40 chars using only letters, numbers, '.', '_', or '-'.",
        )
    version = version_clean

    ds = db.execute(select(Dataset).where(Dataset.name == name)).scalar_one_or_none()
    if not ds:
        ds = Dataset(name=name, created_by=user.id)
        db.add(ds)
        db.flush()

    base_datasets = settings.datasets_dir.resolve()
    dest_dir = (base_datasets / f"{ds.id}_{version}").resolve()
    tmp_zip = (base_datasets / f"{ds.id}_{version}.zip").resolve()
    if not str(dest_dir).startswith(str(base_datasets) + "/") and not str(dest_dir).startswith(str(base_datasets) + "\\"):
        raise HTTPException(status_code=400, detail="Invalid dataset storage path.")
    tmp_zip.write_bytes(raw)

    try:
        report = extract_and_validate_dataset_zip(tmp_zip, dest_dir)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        tmp_zip.unlink(missing_ok=True)

    dv = DatasetVersion(
        dataset_id=ds.id,
        version=version,
        storage_path=str(dest_dir),
        image_count=report["image_count"],
        annotated_count=report["annotated_count"],
        invalid_count=report["invalid_count"],
        duplicate_count=report["duplicate_count"],
        train_split_pct=train_split_pct,
        val_split_pct=val_split_pct,
        test_split_pct=test_split_pct,
        status="ready" if report["invalid_count"] == 0 and report["image_count"] > 0 else "invalid",
        validation_issues=report["validation_issues"],
    )
    db.add(dv)
    db.flush()

    for img in report["images"]:
        db.add(DatasetImage(dataset_version_id=dv.id, **img))

    db.commit()
    broadcast_event("dataset.updated", {"id": dv.id, "action": "uploaded"})
    return {
        "id": dv.id,
        "name": ds.name,
        "version": dv.version,
        "image_count": dv.image_count,
        "annotated_count": dv.annotated_count,
        "invalid_count": dv.invalid_count,
        "duplicate_count": dv.duplicate_count,
        "train_split_pct": dv.train_split_pct,
        "val_split_pct": dv.val_split_pct,
        "test_split_pct": dv.test_split_pct,
        "storage_path": dv.storage_path,
        "status": dv.status,
        "classes": dv.classes,
        "validation_issues": dv.validation_issues,
        "created_at": dv.created_at.isoformat(),
    }


def _serialize_dataset_version(dv: DatasetVersion) -> dict[str, Any]:
    return {
        "id": dv.id,
        "name": dv.dataset.name,
        "version": dv.version,
        "description": dv.dataset.description,
        "image_count": dv.image_count,
        "annotated_count": dv.annotated_count,
        "invalid_count": dv.invalid_count,
        "duplicate_count": dv.duplicate_count,
        "train_split_pct": dv.train_split_pct,
        "val_split_pct": dv.val_split_pct,
        "test_split_pct": dv.test_split_pct,
        "storage_path": dv.storage_path,
        "status": dv.status,
        "classes": dv.classes,
        "validation_issues": dv.validation_issues,
        "created_at": dv.created_at.isoformat(),
    }


@app.get("/api/datasets/{dataset_version_id}")
def get_dataset(
    dataset_version_id: str,
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    dv = db.get(DatasetVersion, dataset_version_id)
    if not dv:
        raise HTTPException(status_code=404, detail="Dataset version not found.")
    imgs = db.execute(
        select(DatasetImage).where(DatasetImage.dataset_version_id == dv.id).order_by(DatasetImage.filename.asc())
    ).scalars().all()
    return {
        "dataset": _serialize_dataset_version(dv),
        "images": [
            {
                "id": img.id,
                "dataset_id": img.dataset_version_id,
                "filename": img.filename,
                "split": img.split,
                "sha256": img.sha256,
                "annotation_count": img.annotation_count,
                "is_valid": img.is_valid,
                "validation_errors": img.validation_errors,
                "preview_url": "",
                "raw_annotation": img.raw_annotation,
            }
            for img in imgs
        ],
    }


@app.post("/api/datasets/{dataset_version_id}/validate")
def validate_dataset(
    dataset_version_id: str,
    _: User = Depends(require_permissions("datasets:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    dv = db.get(DatasetVersion, dataset_version_id)
    if not dv:
        raise HTTPException(status_code=404, detail="Dataset version not found.")
    issues: list[str] = []
    root = Path(dv.storage_path)
    if not root.exists():
        issues.append(f"Dataset directory missing on disk: {dv.storage_path}")
    imgs = db.execute(select(DatasetImage).where(DatasetImage.dataset_version_id == dv.id)).scalars().all()
    invalid_count = 0
    seen_hashes: set[str] = set()
    dup_count = 0
    for img in imgs:
        if img.sha256 in seen_hashes:
            dup_count += 1
        seen_hashes.add(img.sha256)
        if not img.is_valid:
            invalid_count += 1
        if root.exists() and not (root / img.relative_path).is_file():
            issues.append(f"Missing image file: {img.relative_path}")
            invalid_count += 1
    dv.invalid_count = invalid_count
    dv.duplicate_count = dup_count
    dv.validation_issues = issues
    dv.status = "ready" if invalid_count == 0 and len(imgs) > 0 and not issues else "invalid"
    db.commit()
    db.refresh(dv)
    broadcast_event("dataset.updated", {"id": dv.id, "action": "validated", "status": dv.status})
    return _serialize_dataset_version(dv)


@app.delete("/api/datasets/{dataset_version_id}", status_code=204)
def delete_dataset(
    dataset_version_id: str,
    _: User = Depends(require_permissions("datasets:manage")),
    db: Session = Depends(get_db),
) -> Response:
    dv = db.get(DatasetVersion, dataset_version_id)
    if not dv:
        raise HTTPException(status_code=404, detail="Dataset version not found.")
    db.delete(dv)
    db.commit()
    broadcast_event("dataset.updated", {"id": dataset_version_id, "action": "deleted"})
    return Response(status_code=204)


# ----------------------- Training -----------------------

class TrainingStartIn(BaseModel):
    dataset_id: str
    architecture: str = "yolov8"
    model_size: str = "s"
    epochs: int = Field(ge=1, le=500)
    batch_size: int = Field(ge=1, le=128)
    image_size: int = Field(ge=160, le=1280)
    learning_rate: float = Field(gt=0.0, le=0.5)
    device: str = "cpu"


@app.post("/api/training/start", status_code=202)
def start_training(
    payload: TrainingStartIn,
    user: User = Depends(require_permissions("training:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    dv = db.get(DatasetVersion, payload.dataset_id)
    if not dv:
        raise HTTPException(status_code=404, detail="Dataset version not found.")

    job = TrainingJob(
        dataset_version_id=dv.id,
        architecture=payload.architecture,
        model_size=payload.model_size,
        epochs=payload.epochs,
        batch_size=payload.batch_size,
        image_size=payload.image_size,
        learning_rate=payload.learning_rate,
        device=payload.device,
        status="queued",
        created_by=user.id,
    )
    db.add(job)
    db.commit()
    db.refresh(job)

    try:
        train_yolo_task.delay(job.id)
    except Exception as exc:
        job.status = "failed"
        job.error_message = f"Background worker/Redis broker unavailable: {exc.__class__.__name__}"
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Training queue unavailable. Ensure Redis and the Celery/GPU worker are running.",
        ) from exc
    broadcast_event("training.updated", {"id": job.id, "status": job.status})
    return {
        "id": job.id,
        "dataset_id": dv.id,
        "dataset_version": dv.version,
        "architecture": job.architecture,
        "model_size": job.model_size,
        "epochs": job.epochs,
        "current_epoch": job.current_epoch,
        "batch_size": job.batch_size,
        "image_size": job.image_size,
        "learning_rate": job.learning_rate,
        "device": job.device,
        "status": job.status,
        "duration_sec": job.duration_sec,
        "created_at": job.created_at.isoformat(),
        "updated_at": job.updated_at.isoformat(),
    }


def _serialize_training_job(j: TrainingJob, db: Session) -> dict[str, Any]:
    dv = db.get(DatasetVersion, j.dataset_version_id)
    last_m = db.execute(
        select(TrainingMetric).where(TrainingMetric.job_id == j.id).order_by(TrainingMetric.epoch.desc()).limit(1)
    ).scalar_one_or_none()
    return {
        "id": j.id,
        "dataset_id": j.dataset_version_id,
        "dataset_version": dv.version if dv else "unknown",
        "architecture": j.architecture,
        "model_size": j.model_size,
        "epochs": j.epochs,
        "current_epoch": j.current_epoch,
        "batch_size": j.batch_size,
        "image_size": j.image_size,
        "learning_rate": j.learning_rate,
        "device": j.device,
        "status": j.status,
        "train_loss": last_m.train_loss if last_m else None,
        "val_loss": last_m.val_loss if last_m else None,
        "precision": last_m.precision if last_m else None,
        "recall": last_m.recall if last_m else None,
        "f1_score": last_m.f1_score if last_m else None,
        "map50": last_m.map50 if last_m else None,
        "map50_95": last_m.map50_95 if last_m else None,
        "duration_sec": j.duration_sec,
        "error_message": j.error_message,
        "artifact_path": j.artifact_path,
        "created_at": j.created_at.isoformat(),
        "updated_at": j.updated_at.isoformat(),
    }


@app.get("/api/training/jobs")
def list_training_jobs(_: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    jobs = db.execute(select(TrainingJob).order_by(TrainingJob.created_at.desc())).scalars().all()
    return [_serialize_training_job(j, db) for j in jobs]


@app.get("/api/training/jobs/{job_id}")
def get_training_job(
    job_id: str,
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    job = db.get(TrainingJob, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Training job not found.")
    metrics = db.execute(
        select(TrainingMetric).where(TrainingMetric.job_id == job.id).order_by(TrainingMetric.epoch.asc())
    ).scalars().all()
    return {
        "job": _serialize_training_job(job, db),
        "metrics": [
            {
                "epoch": m.epoch,
                "train_loss": m.train_loss,
                "val_loss": m.val_loss,
                "precision": m.precision,
                "recall": m.recall,
                "f1_score": m.f1_score,
                "map50": m.map50,
                "map50_95": m.map50_95,
                "recorded_at": m.recorded_at.isoformat(),
            }
            for m in metrics
        ],
        "logs": [f"Epoch {m.epoch}: train_loss={m.train_loss} val_loss={m.val_loss} map50={m.map50}" for m in metrics],
    }


@app.post("/api/training/jobs/{job_id}/cancel")
def cancel_training(
    job_id: str,
    _: User = Depends(require_permissions("training:manage")),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    job = db.get(TrainingJob, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Training job not found.")
    job.status = "cancelled"
    db.commit()
    broadcast_event("training.updated", {"id": job.id, "status": job.status})
    return {"id": job.id, "status": job.status}


# ----------------------- Models & ONNX -----------------------

@app.get("/api/models")
def list_models(_: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    versions = db.execute(select(ModelVersion).order_by(ModelVersion.created_at.desc())).scalars().all()
    return [
        {
            "id": mv.id,
            "model_name": mv.model.name,
            "version": mv.version,
            "architecture": mv.model.architecture,
            "dataset_version": mv.dataset_version,
            "artifact_path": mv.artifact_path,
            "onnx_path": mv.onnx_path,
            "onnx_validated": mv.onnx_validated,
            "deployment_status": mv.deployment_status,
            "precision": mv.precision,
            "recall": mv.recall,
            "f1_score": mv.f1_score,
            "map50": mv.map50,
            "map50_95": mv.map50_95,
            "file_size_bytes": mv.file_size_bytes,
            "avg_inference_ms": mv.avg_inference_ms,
            "confusion_matrix": mv.confusion_matrix,
            "per_class_metrics": mv.per_class_metrics,
            "training_config": mv.training_config,
            "created_at": mv.created_at.isoformat(),
        }
        for mv in versions
    ]


@app.post("/api/models/{model_version_id}/export-onnx")
def export_onnx(
    model_version_id: str,
    _: User = Depends(require_permissions("models:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    mv = db.get(ModelVersion, model_version_id)
    if not mv:
        raise HTTPException(status_code=404, detail="Model version not found.")
    weights = Path(mv.artifact_path)
    if not weights.is_file():
        raise HTTPException(status_code=404, detail=f"Model artifact missing at {weights}")

    try:
        from ultralytics import YOLO
        import onnxruntime as ort
    except ImportError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Ultralytics YOLO / ONNX Runtime dependencies are not installed on this server.",
        ) from exc

    yolo = YOLO(str(weights))
    exported = yolo.export(format="onnx", opset=17, simplify=True)
    onnx_file = Path(str(exported))
    sess = ort.InferenceSession(str(onnx_file), providers=["CPUExecutionProvider"])
    inference_engine.verify_onnx_session(sess)

    mv.onnx_path = str(onnx_file)
    mv.onnx_validated = True
    db.commit()
    broadcast_event("model.updated", {"id": mv.id, "action": "exported_onnx"})
    return {"id": mv.id, "version": mv.version, "onnx_path": mv.onnx_path, "onnx_validated": True}


@app.post("/api/models/{model_version_id}/activate")
def activate_model(
    model_version_id: str,
    user: User = Depends(require_permissions("models:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    mv = db.get(ModelVersion, model_version_id)
    if not mv:
        raise HTTPException(status_code=404, detail="Model version not found.")
    if not mv.onnx_path or not mv.onnx_validated:
        raise HTTPException(status_code=400, detail="Model must be exported and validated in ONNX Runtime before activation.")
    if not Path(mv.onnx_path).is_file():
        raise HTTPException(status_code=404, detail=f"ONNX artifact missing on storage at {mv.onnx_path}.")

    inference_engine.load_onnx(mv.onnx_path, mv.version)
    db.query(ModelVersion).filter(ModelVersion.deployment_status == "active").update({"deployment_status": "validated"})
    mv.deployment_status = "active"
    db.add(Deployment(model_version_id=mv.id, deployed_by=user.id, status="active", notes="ONNX validated activation"))
    db.commit()
    broadcast_event("model.updated", {"id": mv.id, "version": mv.version, "action": "activated"})
    return {"id": mv.id, "version": mv.version, "deployment_status": "active"}


@app.post("/api/models/{model_version_id}/evaluate")
def evaluate_model(
    model_version_id: str,
    _: User = Depends(require_permissions("models:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    mv = db.get(ModelVersion, model_version_id)
    if not mv:
        raise HTTPException(status_code=404, detail="Model version not found.")
    weights = Path(mv.artifact_path)
    if not weights.is_file():
        raise HTTPException(status_code=404, detail=f"Weights not found at {weights}")
    dv: DatasetVersion | None = None
    if mv.training_job_id:
        job = db.get(TrainingJob, mv.training_job_id)
        if job:
            dv = db.get(DatasetVersion, job.dataset_version_id)
    if not dv:
        dv = db.execute(select(DatasetVersion).where(DatasetVersion.version == mv.dataset_version)).scalars().first()
    if not dv or not (Path(dv.storage_path) / "data.yaml").is_file():
        raise HTTPException(status_code=400, detail="Dataset data.yaml required for holdout evaluation.")

    try:
        from ultralytics import YOLO
    except ImportError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Ultralytics YOLO dependency is not installed on this server.",
        ) from exc

    yolo = YOLO(str(weights))
    metrics = yolo.val(data=str(Path(dv.storage_path) / "data.yaml"), split="test")
    mv.precision = float(metrics.box.mp)
    mv.recall = float(metrics.box.mr)
    mv.f1_score = (2 * mv.precision * mv.recall / (mv.precision + mv.recall)) if (mv.precision + mv.recall) > 0 else 0.0
    mv.map50 = float(metrics.box.map50)
    mv.map50_95 = float(metrics.box.map)
    db.commit()
    broadcast_event("model.updated", {"id": mv.id, "version": mv.version, "action": "evaluated"})
    return {
        "id": mv.id,
        "version": mv.version,
        "precision": mv.precision,
        "recall": mv.recall,
        "f1_score": mv.f1_score,
        "map50": mv.map50,
        "map50_95": mv.map50_95,
    }


@app.post("/api/models/{model_version_id}/rollback")
def rollback_model(
    model_version_id: str,
    user: User = Depends(require_permissions("models:manage")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    target = db.get(ModelVersion, model_version_id)
    if not target or not target.onnx_path or not target.onnx_validated:
        raise HTTPException(status_code=400, detail="Rollback target must be an ONNX-validated model version.")
    if not Path(target.onnx_path).is_file():
        raise HTTPException(status_code=404, detail=f"ONNX artifact missing on storage at {target.onnx_path}.")
    inference_engine.load_onnx(target.onnx_path, target.version)
    db.query(ModelVersion).filter(ModelVersion.deployment_status == "active").update({"deployment_status": "archived"})
    target.deployment_status = "active"
    db.add(Deployment(model_version_id=target.id, deployed_by=user.id, status="rolled_back", notes="Manual rollback"))
    db.commit()
    broadcast_event("model.updated", {"id": target.id, "version": target.version, "action": "rolled_back"})
    return {"id": target.id, "version": target.version, "deployment_status": "active"}


# ----------------------- Real Image Inspection -----------------------

class InspectionStartIn(BaseModel):
    battery_serial: str = Field(min_length=1, max_length=80)
    station_code: str = Field(default="STN-A01", max_length=40)


class InspectionStopIn(BaseModel):
    session_id: str = Field(min_length=1, max_length=80)


@app.post("/api/inspection/start")
def start_inspection_session(
    payload: InspectionStartIn,
    user: User = Depends(require_permissions("inspection:run")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    unit = db.execute(select(BatteryUnit).where(BatteryUnit.serial_number == payload.battery_serial)).scalar_one_or_none()
    if not unit:
        unit = BatteryUnit(serial_number=payload.battery_serial)
        db.add(unit)
        db.commit()

    session_id = str(uuid.uuid4())
    _active_inspection_sessions[session_id] = {
        "session_id": session_id,
        "battery_serial": payload.battery_serial,
        "station_code": payload.station_code,
        "operator_id": user.operator_code,
        "status": "active",
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    broadcast_event(
        "inspection.started",
        {"session_id": session_id, "battery_serial": payload.battery_serial, "station_code": payload.station_code},
    )
    return {
        "session_id": session_id,
        "battery_serial": payload.battery_serial,
        "status": "active",
    }


@app.post("/api/inspection/stop")
def stop_inspection_session(
    payload: InspectionStopIn,
    _: User = Depends(require_permissions("inspection:run")),
) -> dict[str, Any]:
    sess = _active_inspection_sessions.get(payload.session_id)
    if not sess:
        raise HTTPException(status_code=404, detail="Inspection session not found.")
    sess["status"] = "stopped"
    sess["stopped_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    broadcast_event("inspection.stopped", {"session_id": payload.session_id})
    return {"session_id": payload.session_id, "status": "stopped"}


@app.post("/api/inspection/image")
async def inspect_image(
    file: UploadFile = File(...),
    battery_serial: str = Form(...),
    station_code: str = Form("STN-A01"),
    sop_step_number: int = Form(1),
    user: User = Depends(require_permissions("inspection:run")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if not inference_engine.is_loaded:
        model_info = inference_engine.get_status()
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(model_info.get("detail") or "MODEL NOT CONFIGURED — No YOLO/ONNX model is loaded."),
        )

    raw = await file.read()
    try:
        validate_image_upload(raw, file.content_type, file.filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    arr = np.frombuffer(raw, dtype=np.uint8)
    image_bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if image_bgr is None:
        raise HTTPException(status_code=400, detail="Unable to decode uploaded image.")

    keyframe_hash = hashlib.sha256(raw).hexdigest()
    marker_count, fixture_angle, calibrated = calibrator.detect_reference_frame(image_bgr)
    preds, inference_ms = inference_engine.predict(image_bgr, settings.confidence_threshold)

    enriched: list[dict[str, Any]] = []
    overall_status = "PASS"
    for p in preds:
        meas = calibrator.measure_component_orientation(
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
        elif ver_status == "INCORRECT_ORIENTATION":
            overall_status = "FAIL"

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

    unit = db.execute(select(BatteryUnit).where(BatteryUnit.serial_number == battery_serial)).scalar_one_or_none()
    if not unit:
        unit = BatteryUnit(serial_number=battery_serial)
        db.add(unit)
        db.flush()

    ins = Inspection(
        owner_user_id=user.id,
        battery_unit_id=unit.id,
        battery_serial=battery_serial.strip()[:80],
        operator_id=user.id,
        model_version_name=inference_engine.active_model_version or "unknown",
        sop_step_number=sop_step_number,
        keyframe_hash=keyframe_hash,
        inference_ms=inference_ms,
        aruco_markers_detected=marker_count,
        homography_calibrated=calibrated,
        overall_status=overall_status,
    )
    db.add(ins)
    db.flush()

    for det in enriched:
        db.add(Detection(inspection_id=ins.id, **det))

    avg_conf = sum(d["confidence"] for d in enriched) / len(enriched) if enriched else None
    db.add(
        VerificationRecord(
            battery_serial=battery_serial,
            operator_id=user.operator_code,
            station_code=station_code,
            sop_version="v1.0",
            step_number=sop_step_number,
            model_version=inference_engine.active_model_version or "unknown",
            inspection_id=ins.id,
            overall_status=overall_status,
            detections_count=len(enriched),
            avg_confidence=avg_conf,
            inference_ms=inference_ms,
        )
    )

    audit = append_audit_record(
        db,
        battery_serial=battery_serial,
        operator_id=user.operator_code,
        station_id=station_code,
        sop_version="v1.0",
        assembly_step=f"Step {sop_step_number}",
        detection_result=f"{overall_status} ({len(enriched)} detections)",
        confidence_score=avg_conf,
        model_version=inference_engine.active_model_version or "unknown",
        keyframe_hash=keyframe_hash,
    )
    db.commit()
    broadcast_event(
        "inspection.completed",
        {
            "id": ins.id,
            "battery_serial": battery_serial,
            "overall_status": overall_status,
            "detections_count": len(enriched),
        },
    )

    return {
        "id": ins.id,
        "battery_serial": battery_serial,
        "station_id": station_code,
        "model_version": inference_engine.active_model_version,
        "sop_step_number": sop_step_number,
        "inference_ms": inference_ms,
        "aruco_markers_detected": marker_count,
        "homography_calibrated": calibrated,
        "overall_status": overall_status,
        "detections": enriched,
        "audit_hash": audit.current_hash,
        "created_at": ins.created_at.isoformat(),
    }


@app.get("/api/inspections")
@app.get("/api/inspection/history")
def list_verification_history(
    search: str | None = None,
    status_filter: str | None = Query(default=None, alias="status"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    stmt = select(VerificationRecord)
    # Enforce strict record privacy: standard users may only view their own inspections
    if "audit:read" not in get_user_permissions(user):
        stmt = stmt.where(VerificationRecord.operator_id == user.operator_code)
    if search:
        stmt = stmt.where(VerificationRecord.battery_serial.ilike(f"%{search}%"))
    if status_filter:
        stmt = stmt.where(VerificationRecord.overall_status == status_filter)
    total = db.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = db.execute(
        stmt.order_by(VerificationRecord.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
    ).scalars().all()
    return {
        "items": [
            {
                "id": r.id,
                "battery_serial": r.battery_serial,
                "operator_id": r.operator_id,
                "station_code": r.station_code,
                "sop_version": r.sop_version,
                "step_number": r.step_number,
                "model_version": r.model_version,
                "overall_status": r.overall_status,
                "detections_count": r.detections_count,
                "avg_confidence": r.avg_confidence,
                "inference_ms": r.inference_ms,
                "exception_reason": r.exception_reason,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


# ----------------------- SOP & Alerts & Audit -----------------------

@app.get("/api/sop")
def list_sops(_: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    sops = db.execute(select(SopDefinition).order_by(SopDefinition.created_at.desc())).scalars().all()
    return [
        {
            "id": s.id,
            "code": s.code,
            "version": s.version,
            "title": s.title,
            "is_active": s.is_active,
            "created_at": s.created_at.isoformat(),
            "steps": [
                {
                    "id": st.id,
                    "step_number": st.step_number,
                    "title": st.title,
                    "description": st.description,
                    "expected_component": st.expected_component,
                    "expected_angle_deg": st.expected_angle_deg,
                    "angle_tolerance_deg": st.angle_tolerance_deg,
                    "min_confidence": st.min_confidence,
                    "corrective_action": st.corrective_action,
                }
                for st in sorted(s.steps, key=lambda x: x.step_number)
            ],
        }
        for s in sops
    ]


@app.get("/api/sop/{sop_id}")
def get_sop(
    sop_id: str,
    battery_serial: str | None = None,
    _: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    s = db.get(SopDefinition, sop_id)
    if not s:
        raise HTTPException(status_code=404, detail="SOP definition not found.")

    latest_by_step: dict[int, Inspection] = {}
    if battery_serial:
        unit = db.execute(select(BatteryUnit).where(BatteryUnit.serial_number == battery_serial)).scalar_one_or_none()
        if unit:
            ins_rows = db.execute(
                select(Inspection)
                .where(Inspection.battery_unit_id == unit.id)
                .order_by(Inspection.created_at.desc())
            ).scalars().all()
            for row in ins_rows:
                if row.sop_step_number is not None and row.sop_step_number not in latest_by_step:
                    latest_by_step[row.sop_step_number] = row

    steps_out = []
    for st in sorted(s.steps, key=lambda x: x.step_number):
        ins_match = latest_by_step.get(st.step_number)
        status_val = "pending"
        if ins_match:
            if ins_match.overall_status == "PASS":
                status_val = "verified"
            elif ins_match.overall_status == "FAIL":
                status_val = "failed"
            else:
                status_val = "hold"
        steps_out.append(
            {
                "id": st.id,
                "step_number": st.step_number,
                "title": st.title,
                "description": st.description,
                "expected_component": st.expected_component,
                "expected_angle_deg": st.expected_angle_deg,
                "angle_tolerance_deg": st.angle_tolerance_deg,
                "min_confidence": st.min_confidence,
                "corrective_action": st.corrective_action,
                "status": status_val,
                "last_result": ins_match.overall_status if ins_match else None,
                "verified_at": ins_match.created_at.isoformat() if ins_match else None,
            }
        )

    return {
        "id": s.id,
        "code": s.code,
        "version": s.version,
        "title": s.title,
        "is_active": s.is_active,
        "created_at": s.created_at.isoformat(),
        "steps": steps_out,
    }


@app.get("/api/alerts")
def list_alerts(_: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    rows = db.execute(select(Alert).order_by(Alert.created_at.desc()).limit(100)).scalars().all()
    return [
        {
            "id": a.id,
            "severity": a.severity,
            "alert_type": a.alert_type,
            "title": a.title,
            "message": a.message,
            "recommended_action": a.recommended_action,
            "battery_serial": a.battery_serial,
            "station_id": a.station_id,
            "acknowledged": a.acknowledged,
            "acknowledged_by": a.acknowledged_by,
            "created_at": a.created_at.isoformat(),
        }
        for a in rows
    ]


@app.post("/api/alerts/{alert_id}/acknowledge")
def acknowledge_alert(
    alert_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    alert = db.get(Alert, alert_id)
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found.")
    alert.acknowledged = True
    alert.acknowledged_by = user.operator_code
    db.commit()
    broadcast_event("alert.acknowledged", {"id": alert.id, "acknowledged_by": user.operator_code})
    return {"id": alert.id, "acknowledged": True}


@app.get("/api/audit")
def list_audit_logs(
    serial: str | None = None,
    operator: str | None = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    _: User = Depends(require_permissions("audit:read")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    stmt = select(AuditLog)
    if serial:
        stmt = stmt.where(AuditLog.battery_serial.ilike(f"%{serial}%"))
    if operator:
        stmt = stmt.where(AuditLog.operator_id.ilike(f"%{operator}%"))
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
                "sop_version": r.sop_version,
                "assembly_step": r.assembly_step,
                "detection_result": r.detection_result,
                "confidence_score": r.confidence_score,
                "model_version": r.model_version,
                "keyframe_hash": r.keyframe_hash,
                "previous_hash": r.previous_hash,
                "current_hash": r.current_hash,
                "external_anchor_ref": r.external_anchor_ref,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "total": total,
    }


@app.post("/api/audit/verify")
def verify_audit(
    _: User = Depends(require_permissions("audit:read")),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    return verify_audit_chain(db)


class SopVerifyIn(BaseModel):
    sop_id: str
    step_number: int = Field(ge=1)
    battery_serial: str = Field(min_length=1, max_length=80)
    inspection_id: str | None = None
    override_reason: str | None = None


@app.post("/api/sop/verify-step")
def verify_sop_step(
    payload: SopVerifyIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    sop = db.get(SopDefinition, payload.sop_id)
    if not sop:
        raise HTTPException(status_code=404, detail="SOP definition not found.")
    if payload.override_reason:
        perms = get_user_permissions(user)
        if "sop:override" not in perms:
            raise HTTPException(status_code=403, detail="Role not authorized for SOP exception overrides.")
        status_out = "OVERRIDDEN"
        detail = f"Override by {user.operator_code}: {payload.override_reason}"
    else:
        if not payload.inspection_id:
            raise HTTPException(status_code=400, detail="Provide inspection_id or authorized override_reason.")
        ins = db.get(Inspection, payload.inspection_id)
        if not ins:
            raise HTTPException(status_code=404, detail="Referenced inspection not found.")
        status_out = ins.overall_status
        detail = f"Inspection {ins.id} status={ins.overall_status}"

    audit = append_audit_record(
        db,
        battery_serial=payload.battery_serial,
        operator_id=user.operator_code,
        station_id="STN-A01",
        sop_version=sop.version,
        assembly_step=f"Step {payload.step_number}",
        detection_result=f"{status_out} ({detail})",
        confidence_score=None,
        model_version=inference_engine.active_model_version or "none",
        keyframe_hash=hashlib.sha256(f"{payload.battery_serial}:{payload.step_number}:{status_out}".encode()).hexdigest(),
    )
    db.commit()
    broadcast_event(
        "sop.updated",
        {"sop_id": sop.id, "step_number": payload.step_number, "battery_serial": payload.battery_serial, "status": status_out},
    )
    return {"status": status_out, "audit_hash": audit.current_hash}


# ----------------------- WebSocket Event & Training Streams -----------------------

@app.websocket("/ws/events")
async def ws_events_stream(websocket: WebSocket, token: str | None = Query(default=None)) -> None:
    if not token:
        await websocket.close(code=4401)
        return
    try:
        claims = jwt.decode(token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm])
        if claims.get("type", "access") != "access" or not claims.get("sub"):
            await websocket.close(code=4401)
            return
    except JWTError:
        await websocket.close(code=4401)
        return

    await event_broadcaster.connect(websocket)
    try:
        while True:
            # Keep connection alive and tolerate client pings
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        event_broadcaster.disconnect(websocket)


@app.websocket("/ws/training/{job_id}")
async def ws_training_stream(websocket: WebSocket, job_id: str, token: str | None = Query(default=None)) -> None:
    if not token:
        await websocket.close(code=4401)
        return
    try:
        claims = jwt.decode(token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm])
        if claims.get("type", "access") != "access" or not claims.get("sub"):
            await websocket.close(code=4401)
            return
    except JWTError:
        await websocket.close(code=4401)
        return

    if not settings.is_redis_configured:
        await websocket.close(code=1011)
        return
    await websocket.accept()
    try:
        r = aioredis.from_url(settings.redis_url, socket_connect_timeout=2.0)
        pubsub = r.pubsub()
        await pubsub.subscribe(f"training:{job_id}")
    except Exception:
        await websocket.close(code=1011)
        return
    try:
        while True:
            msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
            if msg and msg.get("data"):
                await websocket.send_text(msg["data"].decode("utf-8"))
            await asyncio.sleep(0.1)
    except WebSocketDisconnect:
        pass
    finally:
        await pubsub.unsubscribe(f"training:{job_id}")
        await r.aclose()
