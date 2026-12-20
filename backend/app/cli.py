"""Secure backend CLI for provisioning the first Administrator account and verifying Neon PostgreSQL connectivity.

Usage:
    python -m app.cli verify-db
    python -m app.cli create-admin --email admin@example.com --name "Lead Admin" --operator-code ADM-001
    # Or supply INITIAL_ADMIN_PASSWORD via environment variable for non-interactive deploys.
"""

from __future__ import annotations

import argparse
import getpass
import os
import sys

from sqlalchemy import inspect, select, text

from app.core.security import ensure_default_roles, ensure_user_role_link, hash_password, validate_password_strength
from app.database.session import SessionLocal, engine, engine_init_error
from app.models.entities import User


def cmd_verify_db(_: argparse.Namespace) -> int:
    if engine is None:
        print(f"DATABASE DISCONNECTED — {engine_init_error or 'DATABASE_URL not configured.'}", file=sys.stderr)
        return 1
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
            tables = sorted(inspect(conn).get_table_names())
        print(f"DATABASE CONNECTED — {len(tables)} table(s) found.")
        return 0
    except Exception as exc:
        print(f"DATABASE DISCONNECTED — {exc.__class__.__name__}", file=sys.stderr)
        return 1


def cmd_create_admin(args: argparse.Namespace) -> int:
    if SessionLocal is None:
        print(f"DATABASE DISCONNECTED — {engine_init_error or 'DATABASE_URL not configured.'}", file=sys.stderr)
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
