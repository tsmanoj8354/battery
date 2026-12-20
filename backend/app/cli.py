"""Secure backend CLI for secret diagnostics, Neon PostgreSQL verification, and provisioning the first Administrator.

Usage:
    python -m app.cli check-secret
    python -m app.cli verify-db
    python -m app.cli create-admin --email admin@example.com --name "Lead Admin" --operator-code ADM-001
    # Or supply INITIAL_ADMIN_PASSWORD via environment variable for non-interactive deploys.
"""

from __future__ import annotations

import argparse
import getpass
import os
import sys

CORE_TABLES = ("users", "roles", "inspections", "uploaded_photos", "reports", "audit_logs")


def cmd_check_secret(_: argparse.Namespace) -> int:
    """Safely reports only PRESENT or MISSING for database secrets — never prints values or lengths."""
    noen_present = bool(os.environ.get("noen_db", "").strip())
    db_url_present = bool(os.environ.get("DATABASE_URL", "").strip())
    print(f"noen_db: {'PRESENT' if noen_present else 'MISSING'}")
    print(f"DATABASE_URL: {'PRESENT' if db_url_present else 'MISSING'}")
    source = "noen_db" if noen_present else ("DATABASE_URL" if db_url_present else "NONE")
    print(f"effective_source: {source}")
    return 0 if (noen_present or db_url_present) else 1


def cmd_verify_db(_: argparse.Namespace) -> int:
    from sqlalchemy import inspect, text

    from app.core.config import settings
    from app.database.session import engine, engine_init_error

    if engine is None:
        msg = engine_init_error or "Database secret 'noen_db' (or DATABASE_URL) not configured."
        print(f"DATABASE DISCONNECTED — {msg}", file=sys.stderr)
        return 1
    db_status = settings.database_config_status()
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
            tables = set(inspect(conn).get_table_names())
        missing = [t for t in CORE_TABLES if t not in tables]
        print(
            f"DATABASE CONNECTED — {len(tables)} table(s) found "
            f"(source={db_status['source_env']}, neon={db_status['is_neon']}, ssl_enforced={db_status['ssl_enforced']})."
        )
        print(f"Core tables verified: {len(CORE_TABLES) - len(missing)}/{len(CORE_TABLES)}")
        if missing:
            print(f"Missing core table(s): {', '.join(missing)} — run 'alembic upgrade head'.", file=sys.stderr)
            return 1
        return 0
    except Exception as exc:
        print(f"DATABASE DISCONNECTED — {exc.__class__.__name__}", file=sys.stderr)
        return 1


def cmd_create_admin(args: argparse.Namespace) -> int:
    from sqlalchemy import select

    from app.core.security import ensure_default_roles, ensure_user_role_link, hash_password, validate_password_strength
    from app.database.session import SessionLocal, engine_init_error
    from app.models.entities import User

    if SessionLocal is None:
        msg = engine_init_error or "Database secret 'noen_db' (or DATABASE_URL) not configured."
        print(f"DATABASE DISCONNECTED — {msg}", file=sys.stderr)
        return 1
    password = os.environ.get("INITIAL_ADMIN_PASSWORD") or getpass.getpass("Enter Administrator password: ")
    errors = validate_password_strength(password)
    if errors:
        print("Password rejected:", "; ".join(errors), file=sys.stderr)
        return 1

    db = SessionLocal()
    try:
        roles = ensure_default_roles(db)
        email = args.email.strip().lower()
        existing = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
        if existing:
            print(f"Account already exists for {email}.", file=sys.stderr)
            return 1
        admin_role = roles["Administrator"]
        user = User(
            email=email,
            full_name=args.name.strip(),
            operator_code=args.operator_code.strip().upper(),
            organization=args.organization,
            password_hash=hash_password(password),
            role_id=admin_role.id,
            is_active=True,
        )
        db.add(user)
        db.flush()
        ensure_user_role_link(db, user.id, admin_role.id, user.id)
        db.commit()
        print(f"Administrator account created successfully: {user.email} ({user.operator_code})")
        return 0
    finally:
        db.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="BattGuard Edge Administration CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    check_secret = sub.add_parser("check-secret", help="Safely report PRESENT or MISSING for database secrets")
    check_secret.set_defaults(func=cmd_check_secret)

    verify_db = sub.add_parser("verify-db", help="Test live Neon PostgreSQL connection and list table count")
    verify_db.set_defaults(func=cmd_verify_db)

    create_admin = sub.add_parser("create-admin", help="Create an Administrator account securely")
    create_admin.add_argument("--email", required=True, help="Administrator email address")
    create_admin.add_argument("--name", required=True, help="Administrator full name")
    create_admin.add_argument("--operator-code", required=True, help="Unique operator code (e.g. ADM-001)")
    create_admin.add_argument("--organization", default=None, help="Optional organization name")
    create_admin.set_defaults(func=cmd_create_admin)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
