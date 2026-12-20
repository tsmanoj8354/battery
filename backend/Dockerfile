FROM python:3.11-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8000 \
    WEB_CONCURRENCY=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY backend/requirements.txt /app/requirements.txt
RUN pip install --upgrade pip \
    && pip install --index-url https://download.pytorch.org/whl/cpu "torch==2.5.1" "torchvision==0.20.1" \
    && pip install -r /app/requirements.txt

COPY backend /app/backend
COPY training /app/training

RUN useradd -m -u 1000 battguard && mkdir -p /data/battguard && chown -R battguard:battguard /data/battguard /app
USER battguard

ENV PYTHONPATH=/app/backend

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD curl -fsS http://localhost:${PORT:-8000}/api/health || exit 1

CMD ["sh", "-c", "if [ -n \"${noen_db:-$DATABASE_URL}\" ]; then i=1; while [ $i -le 3 ]; do (cd /app/backend && alembic upgrade head) && break || echo \"[startup] alembic upgrade attempt $i failed (Neon may be waking up); retrying...\"; i=$((i+1)); sleep 3; done; else echo \"[startup] noen_db / DATABASE_URL not set; skipping Alembic migration\"; fi; exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers ${WEB_CONCURRENCY:-1} --proxy-headers"]
