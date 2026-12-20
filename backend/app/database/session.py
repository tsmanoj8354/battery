"""SQLAlchemy 2.0 Neon PostgreSQL engine and session management."""

from __future__ import annotations

import logging
from collections.abc import Generator

from fastapi import HTTPException, status
from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import settings

logger = logging.getLogger("battguard.db")

_db_url = settings.normalized_database_url
engine: Engine | None = None
SessionLocal: sessionmaker[Session] | None = None
engine_init_error: str | None = None

if not _db_url:
    engine_init_error = "Database secret 'noen_db' (or DATABASE_URL) is not configured."
else:
    try:
        if _db_url.startswith("sqlite"):
            _connect_args: dict[str, object] = {"check_same_thread": False}
            _engine_kwargs: dict[str, object] = {"pool_pre_ping": True, "future": True}
        else:
            _connect_args = {"connect_timeout": 5}
            _db_status = settings.database_config_status()
            if _db_status.get("is_neon") and not _db_status.get("ssl_enforced"):
                _connect_args["sslmode"] = "require"
            _engine_kwargs = {
                "pool_pre_ping": True,
                "future": True,
                "pool_size": 10,
                "max_overflow": 20,
                "pool_recycle": 300,
            }
        engine = create_engine(_db_url, connect_args=_connect_args, **_engine_kwargs)
        SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)
    except Exception as exc:
        engine_init_error = f"Invalid database configuration ({exc.__class__.__name__})."
        logger.error("Failed to initialize SQLAlchemy engine: %s", engine_init_error)


class Base(DeclarativeBase):
    pass


def get_db() -> Generator[Session, None, None]:
    if SessionLocal is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=engine_init_error or "DATABASE DISCONNECTED — PostgreSQL engine is not initialized.",
        )
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def get_db_optional() -> Generator[Session | None, None, None]:
    """Yields a SQLAlchemy session if configured, or None so health/status endpoints still return diagnostics."""
    if SessionLocal is None:
        yield None
        return
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
