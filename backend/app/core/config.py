"""Environment-driven settings for BattGuard Edge backend (Render + Neon PostgreSQL).

Uses SECRET_KEY as the canonical signing secret (with backward-compatible JWT_SECRET_KEY alias).
Fails fast at startup if SECRET_KEY is missing or too short when ENVIRONMENT=production.
Zero hardcoded secrets.
"""

from __future__ import annotations

import os
import secrets
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import AliasChoices, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def _normalize_neon_database_url(url: str) -> str:
    """Normalize postgres:// or postgresql:// URLs to psycopg v3 and enforce SSL for Neon hosts."""
    trimmed = url.strip()
    if trimmed.startswith("postgres://"):
        trimmed = "postgresql+psycopg://" + trimmed[len("postgres://") :]
    elif trimmed.startswith("postgresql://") and not trimmed.startswith("postgresql+"):
        trimmed = "postgresql+psycopg://" + trimmed[len("postgresql://") :]

    # Enforce sslmode=require for Neon cloud PostgreSQL endpoints if omitted or weakened
    if "neon.tech" in trimmed.lower():
        parts = urlsplit(trimmed)
        params = dict(parse_qsl(parts.query, keep_blank_values=True))
        if params.get("sslmode", "").lower() not in ("require", "verify-ca", "verify-full"):
            params["sslmode"] = "require"
            trimmed = urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(params), parts.fragment))
    return trimmed


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )

    environment: str = "development"
    log_level: str = "INFO"
    allowed_origins: str = "http://localhost:3000,http://localhost:5173"
    frontend_origin: str = ""
    enable_self_registration: bool = True
    allow_public_admin_bootstrap: bool = False

    # Canonical secret variable: SECRET_KEY (Render generateValue: true); backward-compatible alias: JWT_SECRET_KEY
    jwt_secret_key: str = Field(
        default="",
        validation_alias=AliasChoices("SECRET_KEY", "JWT_SECRET_KEY"),
    )
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 30
    refresh_token_expire_days: int = 7
    remember_me_expire_days: int = 30
    password_reset_expire_minutes: int = 30
    rate_limit_per_minute: int = 120
    public_scan_rate_limit_per_minute: int = 30
    auth_rate_limit_per_minute: int = 20

    # Cookie & CSRF security settings (production cross-origin Render static site -> Render API uses true/none)
    cookie_secure: bool = False
    cookie_samesite: str = "lax"

    # Optional email delivery for password reset tokens
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = "noreply@battguard.local"
    frontend_base_url: str = "http://localhost:3000"

    # Admin MFA policy
    admin_mfa_required: bool = False

    # Outbound authenticated local GPU worker settings
    worker_api_token: str = ""
    worker_offline_after_seconds: int = 120

    # Existing Neon PostgreSQL connection string secret (strictly backend-only, never exposed to frontend).
    # Reads `noen_db` first, with backward-compatible fallback to `DATABASE_URL`.
    database_url: str = Field(
        default="",
        validation_alias=AliasChoices("noen_db", "DATABASE_URL"),
    )
    # Optional Redis broker URL (empty by default so Render deploys without Redis don't probe localhost:6379)
    redis_url: str = ""

    # Private storage roots (outside any public static file mount)
    storage_root: Path = Path("/data/battguard")
    datasets_dir: Path = Path("/data/battguard/datasets")
    models_dir: Path = Path("/data/battguard/models")
    artifacts_dir: Path = Path("/data/battguard/artifacts")
    private_photos_dir: Path = Path("/data/battguard/private_photos")
    private_reports_dir: Path = Path("/data/battguard/private_reports")
    guest_temp_dir: Path = Path("/data/battguard/guest_temp")
    guest_temp_retention_minutes: int = 30
    guest_cleanup_interval_seconds: int = 300
    max_upload_mb: int = 250
    max_image_upload_mb: int = 15

    default_yolo_model_path: str = ""
    default_onnx_model_path: str = ""
    confidence_threshold: float = 0.80
    orientation_tolerance_deg: float = 3.0
    aruco_dict: str = "DICT_4X4_50"
    training_device: str = "cpu"

    audit_anchor_webhook_url: str = ""

    @model_validator(mode="after")
    def _validate_production_secret(self) -> "Settings":
        is_prod = self.environment.strip().lower() == "production"
        secret_val = (self.jwt_secret_key or "").strip()
        if is_prod:
            if not secret_val or len(secret_val) < 32:
                raise ValueError(
                    "SECRET_KEY environment variable is required in production and must be at least 32 characters long. "
                    "Configure SECRET_KEY in Render (generateValue: true) or set JWT_SECRET_KEY."
                )
            # In production cross-origin HTTPS deployments, enforce valid cookie flags when SameSite=None
            if self.cookie_samesite.strip().lower() == "none" and not self.cookie_secure:
                self.cookie_secure = True
        else:
            if not secret_val:
                # Ephemeral cryptographically random key for local dev / pytest only (never hardcoded)
                self.jwt_secret_key = os.environ.get("SECRET_KEY") or os.environ.get("JWT_SECRET_KEY") or secrets.token_urlsafe(48)
        return self

    @property
    def is_production(self) -> bool:
        return self.environment.strip().lower() == "production"

    @property
    def is_redis_configured(self) -> bool:
        val = (self.redis_url or "").strip()
        return bool(val and val.startswith(("redis://", "rediss://", "unix://")))

    @property
    def normalized_database_url(self) -> str:
        raw = (self.database_url or "").strip()
        if not raw:
            return ""
        return _normalize_neon_database_url(raw)

    def database_config_status(self) -> dict[str, object]:
        """Non-secret summary of Neon DB configuration (never returns credentials, host, length, or full URL)."""
        noen_present = bool(os.environ.get("noen_db", "").strip())
        db_url_present = bool(os.environ.get("DATABASE_URL", "").strip())
        source_env = "noen_db" if noen_present else ("DATABASE_URL" if db_url_present else "unset")
        norm = self.normalized_database_url
        secret_presence = {
            "noen_db": "PRESENT" if noen_present else "MISSING",
            "DATABASE_URL": "PRESENT" if db_url_present else "MISSING",
            "effective_config": "PRESENT" if bool(norm) else "MISSING",
        }
        if not norm:
            return {
                "configured": False,
                "source_env": source_env,
                "secret_presence": secret_presence,
                "scheme": "",
                "is_neon": False,
                "ssl_enforced": False,
                "points_to_localhost": False,
            }
        try:
            parts = urlsplit(norm)
            host = (parts.hostname or "").lower()
            params = dict(parse_qsl(parts.query, keep_blank_values=True))
            return {
                "configured": True,
                "source_env": source_env,
                "secret_presence": secret_presence,
                "scheme": parts.scheme,
                "is_neon": "neon.tech" in host,
                "ssl_enforced": params.get("sslmode", "").lower() in ("require", "verify-ca", "verify-full"),
                "points_to_localhost": host in ("localhost", "127.0.0.1", "::1"),
            }
        except Exception:
            return {
                "configured": False,
                "source_env": source_env,
                "secret_presence": secret_presence,
                "scheme": "invalid",
                "is_neon": False,
                "ssl_enforced": False,
                "points_to_localhost": False,
            }

    @property
    def cors_origins(self) -> list[str]:
        origins: list[str] = []
        # In production, avoid injecting localhost defaults unless explicitly included via ALLOWED_ORIGINS
        sources = (
            (self.frontend_origin, self.allowed_origins if self.allowed_origins != "http://localhost:3000,http://localhost:5173" else "")
            if self.is_production
            else (self.allowed_origins, self.frontend_origin, self.frontend_base_url)
        )
        for raw in sources:
            if not raw:
                continue
            for item in raw.split(","):
                clean = item.strip().rstrip("/")
                if clean and clean != "*" and clean not in origins:
                    origins.append(clean)
        return origins

    @property
    def effective_frontend_url(self) -> str:
        if self.frontend_origin.strip():
            return self.frontend_origin.split(",")[0].strip().rstrip("/")
        return self.frontend_base_url.strip().rstrip("/")

    def ensure_storage_dirs(self) -> None:
        for directory in (
            self.storage_root,
            self.datasets_dir,
            self.models_dir,
            self.artifacts_dir,
            self.private_photos_dir,
            self.private_reports_dir,
            self.guest_temp_dir,
        ):
            Path(directory).mkdir(parents=True, exist_ok=True)


settings = Settings()
