"""Authentication, Registration, Refresh Session, Password Reset, and Admin Login (with MFA) routes."""

from __future__ import annotations

import hashlib
import re
import secrets
import smtplib
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit.hash_chain import append_audit_record
from app.core.config import settings
from app.core.security import (
    REFRESH_COOKIE_NAME,
    create_access_token,
    create_user_session,
    ensure_default_roles,
    ensure_user_role_link,
    generate_totp_secret,
    get_current_user,
    get_user_permissions,
    hash_password,
    hash_token,
    validate_password_strength,
    verify_csrf_header_if_cookie_auth,
    verify_password,
    verify_totp_code,
)
from app.database.session import get_db
from app.models.entities import PasswordResetToken, Role, User, UserSession

router = APIRouter(prefix="/api/auth", tags=["authentication"])

_auth_rate_buckets: dict[str, deque[float]] = defaultdict(deque)


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("X-Forwarded-For", "")
    if fwd:
        first = fwd.split(",")[0].strip()
        if first and re.match(r"^[0-9A-Fa-f:\.]{3,45}$", first):
            return first
    return request.client.host if request.client else "unknown"


def _enforce_auth_rate_limit(request: Request) -> None:
    ip = _client_ip(request)
    now = time.monotonic()
    if len(_auth_rate_buckets) > 2000:
        stale_keys = [k for k, b in _auth_rate_buckets.items() if not b or now - b[-1] > 60.0]
        for k in stale_keys:
            _auth_rate_buckets.pop(k, None)
    bucket = _auth_rate_buckets[ip]
    while bucket and now - bucket[0] > 60.0:
        bucket.popleft()
    if len(bucket) >= settings.auth_rate_limit_per_minute:
        raise HTTPException(status_code=429, detail="Too many authentication attempts. Try again shortly.")
    bucket.append(now)


def _set_refresh_cookie(response: Response, raw_refresh: str, remember_me: bool) -> None:
    max_age = (settings.remember_me_expire_days if remember_me else settings.refresh_token_expire_days) * 86400
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=raw_refresh,
        httponly=True,
        secure=settings.cookie_secure,
        samesite=settings.cookie_samesite if settings.cookie_samesite in ("lax", "strict", "none") else "lax",
        max_age=max_age,
        path="/api/auth",
    )


def _clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(key=REFRESH_COOKIE_NAME, path="/api/auth")


def serialize_user(user: User) -> dict[str, Any]:
    return {
        "id": user.id,
        "email": user.email,
        "full_name": user.full_name,
        "operator_code": user.operator_code,
        "organization": user.organization,
        "employee_id": user.employee_id,
        "role": user.role.name if user.role else "User",
        "permissions": get_user_permissions(user),
        "is_active": user.is_active,
        "mfa_enabled": user.mfa_enabled,
        "last_login_at": user.last_login_at.isoformat() if user.last_login_at else None,
        "created_at": user.created_at.isoformat(),
    }


def _send_reset_email(to_email: str, reset_link: str) -> bool:
    if not settings.smtp_host:
        return False
    msg = EmailMessage()
    msg["Subject"] = "BattGuard Edge — Password Reset Request"
    msg["From"] = settings.smtp_from
    msg["To"] = to_email
    msg.set_content(
        f"You requested a password reset for your BattGuard Edge account.\n\n"
        f"Open this link within {settings.password_reset_expire_minutes} minutes:\n{reset_link}\n\n"
        f"If you did not request this, ignore this email."
    )
    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as smtp:
            smtp.starttls()
            if settings.smtp_user and settings.smtp_password:
                smtp.login(settings.smtp_user, settings.smtp_password)
            smtp.send_message(msg)
        return True
    except Exception:
        return False


class RegisterIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=160)
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)
    confirm_password: str = Field(min_length=1, max_length=128)
    organization: str | None = Field(default=None, max_length=160)
    employee_id: str | None = Field(default=None, max_length=80)
    accept_terms: bool


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)
    remember_me: bool = False


class AdminLoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)
    mfa_code: str | None = Field(default=None, max_length=12)
    remember_me: bool = False


class BootstrapIn(BaseModel):
    email: EmailStr
    full_name: str = Field(min_length=2, max_length=160)
    operator_code: str = Field(min_length=2, max_length=40)
    password: str = Field(min_length=10, max_length=128)


class ForgotPasswordIn(BaseModel):
    email: EmailStr


class ResetPasswordIn(BaseModel):
    token: str = Field(min_length=16, max_length=256)
    new_password: str = Field(min_length=1, max_length=128)
    confirm_password: str = Field(min_length=1, max_length=128)


class RefreshIn(BaseModel):
    refresh_token: str | None = None


class MfaEnableIn(BaseModel):
    code: str = Field(min_length=6, max_length=12)


@router.get("/status")
def auth_status(db: Session = Depends(get_db)) -> dict[str, Any]:
    user_count = db.execute(select(func.count(User.id))).scalar_one()
    admin_count = db.execute(
        select(func.count(User.id)).join(Role, User.role_id == Role.id).where(Role.name == "Administrator")
    ).scalar_one()
    return {
        "bootstrap_required": user_count == 0,
        "admin_configured": admin_count > 0,
        "self_registration_enabled": settings.enable_self_registration,
        "admin_mfa_required": settings.admin_mfa_required,
        "public_admin_bootstrap_enabled": bool(settings.allow_public_admin_bootstrap or not settings.is_production),
    }


@router.post("/bootstrap")
def bootstrap_admin(
    payload: BootstrapIn,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _enforce_auth_rate_limit(request)
    if settings.is_production and not settings.allow_public_admin_bootstrap:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Public administrator registration is disabled in production. Use 'python -m app.cli create-admin' on the server.",
        )
    if db.execute(select(func.count(User.id))).scalar_one() > 0:
        raise HTTPException(status_code=403, detail="Initial administrator already configured.")
    pw_errors = validate_password_strength(payload.password)
    if pw_errors:
        raise HTTPException(status_code=400, detail=f"Password must include: {', '.join(pw_errors)}.")

    roles = ensure_default_roles(db)
    admin_role = roles["Administrator"]
    user = User(
        email=payload.email.lower(),
        full_name=payload.full_name.strip(),
        operator_code=payload.operator_code.strip().upper(),
        password_hash=hash_password(payload.password),
        role_id=admin_role.id,
        is_active=True,
        last_login_at=datetime.now(timezone.utc),
    )
    db.add(user)
    db.flush()
    ensure_user_role_link(db, user.id, admin_role.id, user.id)
    sess, raw_refresh = create_user_session(
        db,
        user,
        remember_me=False,
        ip_address=_client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )
    append_audit_record(
        db,
        battery_serial="SYSTEM",
        operator_id=user.operator_code,
        station_id="AUTH",
        sop_version="auth-v1",
        assembly_step="Admin Bootstrap",
        detection_result=f"Initial administrator created ({user.email})",
        confidence_score=None,
        model_version="n/a",
        keyframe_hash=hashlib.sha256(f"bootstrap:{user.id}".encode()).hexdigest(),
    )
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="An account with this email or operator code already exists.") from exc
    db.refresh(user)
    _set_refresh_cookie(response, raw_refresh, False)
    token = create_access_token(user.id, "Administrator", sess.id)
    return {"access_token": token, "user": serialize_user(user)}


@router.post("/register", status_code=status.HTTP_201_CREATED)
def register_user(
    payload: RegisterIn,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _enforce_auth_rate_limit(request)
    if not settings.enable_self_registration:
        raise HTTPException(status_code=403, detail="Public user registration is disabled by server configuration.")
    if not payload.accept_terms:
        raise HTTPException(status_code=400, detail="You must accept the Terms and Conditions to register.")
    if payload.password != payload.confirm_password:
        raise HTTPException(status_code=400, detail="Password and confirmation do not match.")
    pw_errors = validate_password_strength(payload.password)
    if pw_errors:
        raise HTTPException(status_code=400, detail=f"Password must include: {', '.join(pw_errors)}.")

    email = payload.email.lower().strip()
    existing = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail="An account with this email address already exists.")

    roles = ensure_default_roles(db)
    # Never permit registering as Administrator or privileged role
    user_role = roles["User"]
    operator_code = f"USR-{secrets.token_hex(4).upper()}"

    user = User(
        email=email,
        full_name=payload.full_name.strip(),
        operator_code=operator_code,
        organization=payload.organization.strip() if payload.organization else None,
        employee_id=payload.employee_id.strip() if payload.employee_id else None,
        password_hash=hash_password(payload.password),
        role_id=user_role.id,
        is_active=True,
    )
    db.add(user)
    db.flush()
    ensure_user_role_link(db, user.id, user_role.id, user.id)
    append_audit_record(
        db,
        battery_serial="SYSTEM",
        operator_id=user.operator_code,
        station_id="AUTH",
        sop_version="auth-v1",
        assembly_step="User Registration",
        detection_result=f"Registered standard user account ({user.email})",
        confidence_score=None,
        model_version="n/a",
        keyframe_hash=hashlib.sha256(f"register:{user.id}".encode()).hexdigest(),
    )
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="An account with this email address already exists.") from exc
    db.refresh(user)
    return {"message": "Registration successful. Please sign in.", "user": serialize_user(user)}


@router.post("/login")
def login(
    payload: LoginIn,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _enforce_auth_rate_limit(request)
    email = payload.email.lower().strip()
    user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if not user or not user.is_active or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password.")

    role_name = user.role.name if user.role else "User"
    user.last_login_at = datetime.now(timezone.utc)
    sess, raw_refresh = create_user_session(
        db,
        user,
        remember_me=payload.remember_me,
        ip_address=_client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )
    db.commit()
    db.refresh(user)

    _set_refresh_cookie(response, raw_refresh, payload.remember_me)
    token = create_access_token(user.id, role_name, sess.id)
    return {"access_token": token, "user": serialize_user(user)}


@router.post("/admin-login")
def admin_login(
    payload: AdminLoginIn,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _enforce_auth_rate_limit(request)
    email = payload.email.lower().strip()
    ip_addr = _client_ip(request)
    user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()

    if not user or not user.is_active or not verify_password(payload.password, user.password_hash):
        append_audit_record(
            db,
            battery_serial="SYSTEM",
            operator_id=email[:40],
            station_id="ADMIN-AUTH",
            sop_version="auth-v1",
            assembly_step="Admin Login Failed",
            detection_result=f"Failed administrator login from {ip_addr}",
            confidence_score=None,
            model_version="n/a",
            keyframe_hash=hashlib.sha256(f"admin_fail:{email}:{time.time()}".encode()).hexdigest(),
        )
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid administrator credentials.")

    role_name = user.role.name if user.role else "User"
    if role_name != "Administrator":
        append_audit_record(
            db,
            battery_serial="SYSTEM",
            operator_id=user.operator_code,
            station_id="ADMIN-AUTH",
            sop_version="auth-v1",
            assembly_step="Admin Login Denied",
            detection_result=f"Non-admin role '{role_name}' rejected on /admin-login from {ip_addr}",
            confidence_score=None,
            model_version="n/a",
            keyframe_hash=hashlib.sha256(f"admin_deny:{user.id}:{time.time()}".encode()).hexdigest(),
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator role required to access this portal.",
        )

    if user.mfa_enabled:
        if not payload.mfa_code or not user.mfa_secret or not verify_totp_code(user.mfa_secret, payload.mfa_code):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Valid 6-digit MFA code required.")
    elif settings.admin_mfa_required:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator MFA is enforced by policy. Configure TOTP MFA via account security settings.",
        )

    user.last_login_at = datetime.now(timezone.utc)
    sess, raw_refresh = create_user_session(
        db,
        user,
        remember_me=payload.remember_me,
        ip_address=ip_addr,
        user_agent=request.headers.get("user-agent"),
    )
    append_audit_record(
        db,
        battery_serial="SYSTEM",
        operator_id=user.operator_code,
        station_id="ADMIN-AUTH",
        sop_version="auth-v1",
        assembly_step="Admin Login Success",
        detection_result=f"Administrator signed in from {ip_addr}",
        confidence_score=None,
        model_version="n/a",
        keyframe_hash=hashlib.sha256(f"admin_ok:{user.id}:{sess.id}".encode()).hexdigest(),
    )
    db.commit()
    db.refresh(user)

    _set_refresh_cookie(response, raw_refresh, payload.remember_me)
    token = create_access_token(user.id, role_name, sess.id)
    return {"access_token": token, "user": serialize_user(user)}


@router.post("/refresh")
def refresh_session(
    request: Request,
    response: Response,
    payload: RefreshIn | None = None,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    verify_csrf_header_if_cookie_auth(request)
    raw_token = request.cookies.get(REFRESH_COOKIE_NAME) or (payload.refresh_token if payload else None)
    if not raw_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh session token missing.")

    token_hash = hash_token(raw_token)
    sess = db.execute(select(UserSession).where(UserSession.refresh_token_hash == token_hash)).scalar_one_or_none()
    now = datetime.now(timezone.utc)
    if not sess or sess.revoked_at is not None:
        _clear_refresh_cookie(response)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session revoked or invalid.")
    exp = sess.expires_at if sess.expires_at.tzinfo else sess.expires_at.replace(tzinfo=timezone.utc)
    if exp <= now:
        _clear_refresh_cookie(response)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired. Please sign in again.")

    user = db.execute(select(User).where(User.id == sess.user_id, User.is_active.is_(True))).scalar_one_or_none()
    if not user:
        _clear_refresh_cookie(response)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Account disabled or removed.")

    # Rotate refresh token on every refresh
    new_raw = secrets.token_urlsafe(48)
    sess.refresh_token_hash = hash_token(new_raw)
    ttl_days = settings.remember_me_expire_days if sess.remember_me else settings.refresh_token_expire_days
    sess.expires_at = now + timedelta(days=ttl_days)
    db.commit()

    _set_refresh_cookie(response, new_raw, sess.remember_me)
    role_name = user.role.name if user.role else "User"
    access_token = create_access_token(user.id, role_name, sess.id)
    return {"access_token": access_token, "user": serialize_user(user)}


@router.post("/logout")
def logout(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> dict[str, str]:
    verify_csrf_header_if_cookie_auth(request)
    raw_token = request.cookies.get(REFRESH_COOKIE_NAME)
    if raw_token:
        sess = db.execute(
            select(UserSession).where(UserSession.refresh_token_hash == hash_token(raw_token))
        ).scalar_one_or_none()
        if sess and sess.revoked_at is None:
            sess.revoked_at = datetime.now(timezone.utc)
            db.commit()
    _clear_refresh_cookie(response)
    return {"status": "logged_out"}


@router.post("/forgot-password")
def forgot_password(
    payload: ForgotPasswordIn,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    _enforce_auth_rate_limit(request)
    email = payload.email.lower().strip()
    user = db.execute(select(User).where(User.email == email, User.is_active.is_(True))).scalar_one_or_none()
    email_sent = False
    if user:
        raw_reset = secrets.token_urlsafe(32)
        db.add(
            PasswordResetToken(
                user_id=user.id,
                token_hash=hash_token(raw_reset),
                expires_at=datetime.now(timezone.utc) + timedelta(minutes=settings.password_reset_expire_minutes),
            )
        )
        db.commit()
        reset_link = f"{settings.effective_frontend_url}/reset-password?token={raw_reset}"
        email_sent = _send_reset_email(user.email, reset_link)

    return {
        "message": "If an account exists for that email, a password reset link has been issued.",
        "smtp_configured": bool(settings.smtp_host),
        "email_dispatched": email_sent,
    }


@router.post("/reset-password")
def reset_password(
    payload: ResetPasswordIn,
    request: Request,
    db: Session = Depends(get_db),
) -> dict[str, str]:
    _enforce_auth_rate_limit(request)
    if payload.new_password != payload.confirm_password:
        raise HTTPException(status_code=400, detail="New password and confirmation do not match.")
    pw_errors = validate_password_strength(payload.new_password)
    if pw_errors:
        raise HTTPException(status_code=400, detail=f"Password must include: {', '.join(pw_errors)}.")

    row = db.execute(
        select(PasswordResetToken).where(PasswordResetToken.token_hash == hash_token(payload.token))
    ).scalar_one_or_none()
    now = datetime.now(timezone.utc)
    if not row or row.used_at is not None:
        raise HTTPException(status_code=400, detail="Reset token is invalid or already used.")
    exp = row.expires_at if row.expires_at.tzinfo else row.expires_at.replace(tzinfo=timezone.utc)
    if exp <= now:
        raise HTTPException(status_code=400, detail="Reset token has expired. Request a new one.")

    user = db.get(User, row.user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=400, detail="Associated account is unavailable.")

    user.password_hash = hash_password(payload.new_password)
    row.used_at = now
    # Revoke all existing sessions for security
    active_sessions = db.execute(
        select(UserSession).where(UserSession.user_id == user.id, UserSession.revoked_at.is_(None))
    ).scalars().all()
    for sess in active_sessions:
        sess.revoked_at = now
    db.commit()
    return {"message": "Password updated successfully. Please sign in with your new password."}


@router.get("/me")
def me(user: User = Depends(get_current_user)) -> dict[str, Any]:
    return serialize_user(user)


@router.post("/mfa/setup")
def mfa_setup(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> dict[str, str]:
    if user.mfa_enabled:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="MFA is already enabled on this account.",
        )
    secret = generate_totp_secret()
    user.mfa_secret = secret
    user.mfa_enabled = False
    db.commit()
    otpauth_uri = f"otpauth://totp/BattGuard%20Edge:{user.email}?secret={secret}&issuer=BattGuard%20Edge"
    return {"secret": secret, "otpauth_uri": otpauth_uri}


@router.post("/mfa/enable")
def mfa_enable(
    payload: MfaEnableIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if not user.mfa_secret or not verify_totp_code(user.mfa_secret, payload.code):
        raise HTTPException(status_code=400, detail="Invalid 6-digit verification code.")
    user.mfa_enabled = True
    db.commit()
    return {"mfa_enabled": True}
