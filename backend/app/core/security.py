"""Authentication, Argon2id hashing, JWT/refresh sessions, TOTP MFA, password strength, and RBAC guards."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import struct
import time
from datetime import datetime, timedelta, timezone
from typing import Iterable

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from pwdlib import PasswordHash
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.database.session import get_db
from app.models.entities import Permission, Role, User, UserRoleLink, UserSession

password_hasher = PasswordHash.recommended()
bearer_scheme = HTTPBearer(auto_error=False)

ROLE_PERMISSIONS: dict[str, set[str]] = {
    "Administrator": {
        "datasets:manage",
        "training:manage",
        "models:manage",
        "inspection:run",
        "sop:override",
        "audit:read",
        "users:manage",
        "settings:manage",
        "admin:access",
        "own:read",
        "own:write",
    },
    "AI Engineer": {
        "datasets:manage",
        "training:manage",
        "models:manage",
        "inspection:run",
        "audit:read",
        "own:read",
        "own:write",
    },
    "Quality Inspector": {
        "inspection:run",
        "sop:override",
        "audit:read",
        "own:read",
        "own:write",
    },
    "Technician": {"inspection:run", "own:read", "own:write"},
    "Auditor": {"audit:read", "own:read"},
    "User": {"inspection:run", "own:read", "own:write"},
}

REFRESH_COOKIE_NAME = "bg_refresh_token"
GUEST_CLAIM_PURPOSE = "guest_scan_claim"


def hash_password(plain_password: str) -> str:
    return password_hasher.hash(plain_password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return password_hasher.verify(plain_password, hashed_password)


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def validate_password_strength(password: str) -> list[str]:
    issues: list[str] = []
    if len(password) < 10:
        issues.append("at least 10 characters")
    if not re.search(r"[A-Z]", password):
        issues.append("one uppercase letter")
    if not re.search(r"[a-z]", password):
        issues.append("one lowercase letter")
    if not re.search(r"\d", password):
        issues.append("one number")
    if not re.search(r"[^A-Za-z0-9]", password):
        issues.append("one special symbol")
    return issues


def create_access_token(user_id: str, role_name: str, session_id: str | None = None) -> str:
    now = datetime.now(timezone.utc)
    expire = now + timedelta(minutes=settings.jwt_expire_minutes)
    payload: dict[str, object] = {
        "sub": user_id,
        "role": role_name,
        "type": "access",
        "exp": expire,
        "iat": now,
    }
    if session_id:
        payload["sid"] = session_id
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def create_guest_claim_token(storage_key: str, scan_summary: dict[str, object]) -> str:
    """Short-lived signed token referencing a temporary guest scan so users can explicitly confirm saving it after login."""
    now = datetime.now(timezone.utc)
    expire = now + timedelta(minutes=settings.guest_temp_retention_minutes)
    payload = {
        "purpose": GUEST_CLAIM_PURPOSE,
        "storage_key": storage_key,
        "summary": scan_summary,
        "exp": expire,
        "iat": now,
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def decode_guest_claim_token(token: str) -> dict[str, object]:
    try:
        payload = jwt.decode(token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm])
    except JWTError as exc:
        raise HTTPException(status_code=400, detail="Guest scan reference has expired or is invalid.") from exc
    if payload.get("purpose") != GUEST_CLAIM_PURPOSE or not payload.get("storage_key"):
        raise HTTPException(status_code=400, detail="Invalid guest scan claim token.")
    return payload


def create_user_session(
    db: Session,
    user: User,
    *,
    remember_me: bool = False,
    ip_address: str | None = None,
    user_agent: str | None = None,
) -> tuple[UserSession, str]:
    raw_refresh = secrets.token_urlsafe(48)
    ttl_days = settings.remember_me_expire_days if remember_me else settings.refresh_token_expire_days
    sess = UserSession(
        user_id=user.id,
        refresh_token_hash=hash_token(raw_refresh),
        remember_me=remember_me,
        ip_address=ip_address[:64] if ip_address else None,
        user_agent=user_agent[:255] if user_agent else None,
        expires_at=datetime.now(timezone.utc) + timedelta(days=ttl_days),
    )
    db.add(sess)
    db.flush()
    return sess, raw_refresh


def verify_totp_code(secret_b32: str, code: str, window: int = 1) -> bool:
    """RFC 6238 TOTP verification using stdlib hmac/sha1 (no external dependency required)."""
    if not secret_b32 or not code:
        return False
    clean_code = code.strip().replace(" ", "")
    if not clean_code.isdigit() or len(clean_code) != 6:
        return False
    try:
        padded = secret_b32.strip().upper()
        padded += "=" * ((8 - len(padded) % 8) % 8)
        key = base64.b32decode(padded, casefold=True)
    except Exception:
        return False
    counter = int(time.time()) // 30
    for offset in range(-window, window + 1):
        msg = struct.pack(">Q", counter + offset)
        digest = hmac.new(key, msg, hashlib.sha1).digest()
        pos = digest[-1] & 0x0F
        truncated = struct.unpack(">I", digest[pos : pos + 4])[0] & 0x7FFFFFFF
        candidate = f"{truncated % 1_000_000:06d}"
        if hmac.compare_digest(candidate, clean_code):
            return True
    return False


def generate_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def verify_csrf_header_if_cookie_auth(request: Request) -> None:
    """Protect cookie-authenticated state-changing endpoints against cross-site request forgery."""
    if REFRESH_COOKIE_NAME not in request.cookies:
        return
    req_with = request.headers.get("X-Requested-With")
    origin = request.headers.get("Origin")
    if req_with == "BattGuardEdgeSPA":
        return
    if origin and origin.rstrip("/") in settings.cors_origins:
        return
    raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="CSRF verification failed.")


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    if not credentials or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")
    try:
        payload = jwt.decode(
            credentials.credentials,
            settings.jwt_secret_key,
            algorithms=[settings.jwt_algorithm],
        )
        user_id = payload.get("sub")
        token_type = payload.get("type", "access")
        if not user_id or token_type != "access":
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid access token.")
    except JWTError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Expired or invalid token.") from exc

    user = db.execute(select(User).where(User.id == user_id, User.is_active.is_(True))).scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account not found or disabled.")
    return user


def get_optional_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User | None:
    if not credentials or credentials.scheme.lower() != "bearer":
        return None
    try:
        payload = jwt.decode(
            credentials.credentials,
            settings.jwt_secret_key,
            algorithms=[settings.jwt_algorithm],
        )
        user_id = payload.get("sub")
        if not user_id or payload.get("type", "access") != "access":
            return None
    except JWTError:
        return None
    return db.execute(select(User).where(User.id == user_id, User.is_active.is_(True))).scalar_one_or_none()


def get_user_permissions(user: User) -> list[str]:
    role_name = user.role.name if user.role else ""
    return sorted(ROLE_PERMISSIONS.get(role_name, set()))


def require_permissions(*required: str):
    def checker(user: User = Depends(get_current_user)) -> User:
        role_name = user.role.name if user.role else ""
        granted = ROLE_PERMISSIONS.get(role_name, set())
        missing = [perm for perm in required if perm not in granted]
        if missing:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Insufficient role permissions. Missing: {', '.join(missing)}",
            )
        return user

    return checker


def require_admin(user: User = Depends(get_current_user)) -> User:
    if not user.role or user.role.name != "Administrator":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator privileges required.",
        )
    return user


def ensure_default_roles(db: Session, role_names: Iterable[str] | None = None) -> dict[str, Role]:
    names = list(role_names or ROLE_PERMISSIONS.keys())
    existing_roles = {r.name: r for r in db.execute(select(Role)).scalars().all()}
    existing_perms = {p.code: p for p in db.execute(select(Permission)).scalars().all()}

    for name in names:
        if name not in existing_roles:
            role = Role(name=name, description=f"BattGuard Edge {name} role")
            db.add(role)
            db.flush()
            existing_roles[name] = role
        role_obj = existing_roles[name]
        desired_codes = ROLE_PERMISSIONS.get(name, set())
        for code in desired_codes:
            if code not in existing_perms:
                perm = Permission(code=code, description=f"Permission {code}")
                db.add(perm)
                db.flush()
                existing_perms[code] = perm
            if existing_perms[code] not in role_obj.permissions:
                role_obj.permissions.append(existing_perms[code])
    db.flush()
    return existing_roles


def ensure_user_role_link(db: Session, user_id: str, role_id: str, assigned_by: str | None = None) -> None:
    existing = db.execute(
        select(UserRoleLink).where(UserRoleLink.user_id == user_id, UserRoleLink.role_id == role_id)
    ).scalar_one_or_none()
    if not existing:
        db.add(UserRoleLink(user_id=user_id, role_id=role_id, assigned_by=assigned_by))
        db.flush()
