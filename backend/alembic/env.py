"""Alembic migration environment reading `noen_db` (or DATABASE_URL fallback) from app.core.config."""

from logging.config import fileConfig
from alembic import context
from sqlalchemy import engine_from_config, pool

from app.core.config import settings
from app.database.session import Base
from app.models import entities  # noqa: F401 — ensure all 28 models are registered

_db_url = settings.normalized_database_url
if not _db_url:
    raise RuntimeError("Database secret 'noen_db' (or DATABASE_URL) is not configured for Alembic migrations.")

config = context.config
config.set_main_option("sqlalchemy.url", _db_url.replace("%", "%%"))

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    context.configure(url=_db_url, target_metadata=target_metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connect_args: dict[str, object] = {}
    if not _db_url.startswith("sqlite"):
        connect_args["connect_timeout"] = 10
        db_status = settings.database_config_status()
        if db_status.get("is_neon") and not db_status.get("ssl_enforced"):
            connect_args["sslmode"] = "require"
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
        connect_args=connect_args,
    )
    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
