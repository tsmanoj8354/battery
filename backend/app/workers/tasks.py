"""Celery application and real background workers for YOLO training, evaluation, and ONNX export."""

from __future__ import annotations

import json
import time
from pathlib import Path

import redis
from celery import Celery

from app.core.config import settings
from app.database.session import SessionLocal
from app.models.entities import DatasetVersion, ModelRecord, ModelVersion, TrainingJob, TrainingMetric

_broker = settings.redis_url.strip() if settings.is_redis_configured else None
celery_app = Celery("battguard_edge", broker=_broker, backend=_broker)
celery_app.conf.task_track_started = True


def _publish(job_id: str, payload: dict) -> None:
    if not settings.is_redis_configured:
        return
    try:
        r = redis.from_url(settings.redis_url)
        r.publish(f"training:{job_id}", json.dumps(payload))
    except Exception:
        pass


@celery_app.task(bind=True, name="battguard.train_yolo")
def train_yolo_task(self, job_id: str) -> dict:
    if SessionLocal is None:
        return {"error": "Database not configured"}
    db = SessionLocal()
    started = time.time()
    try:
        job = db.get(TrainingJob, job_id)
        if not job:
            return {"error": "TrainingJob not found"}

        ds_version = db.get(DatasetVersion, job.dataset_version_id)
        if not ds_version:
            job.status = "failed"
            job.error_message = "Dataset version not found."
            db.commit()
            return {"error": job.error_message}

        data_yaml = Path(ds_version.storage_path) / "data.yaml"
        if not data_yaml.is_file():
            job.status = "failed"
            job.error_message = f"Missing data.yaml at {data_yaml}"
            db.commit()
            _publish(job_id, {"type": "log", "log": job.error_message})
            return {"error": job.error_message}

        job.status = "running"
        job.celery_task_id = self.request.id
        db.commit()
        _publish(job_id, {"type": "status", "status": "running"})

        from ultralytics import YOLO

        weights_name = f"{job.architecture}{job.model_size}.pt"
        model = YOLO(weights_name)

        def on_epoch_end(trainer) -> None:
            db_inner = SessionLocal()
            try:
                j = db_inner.get(TrainingJob, job_id)
                if j and j.status == "cancelled":
                    raise KeyboardInterrupt("Training job cancelled by operator.")
                epoch = int(trainer.epoch) + 1
                metrics = trainer.metrics or {}
                loss_items = (
                    trainer.label_loss_items(trainer.tloss, prefix="train")
                    if getattr(trainer, "tloss", None) is not None and hasattr(trainer, "label_loss_items")
                    else {}
                ) or {}
                train_loss = float(loss_items.get("train/box_loss", 0.0)) + float(loss_items.get("train/cls_loss", 0.0))
                prec = float(metrics.get("metrics/precision(B)", 0.0))
                rec = float(metrics.get("metrics/recall(B)", 0.0))
                f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
                map50 = float(metrics.get("metrics/mAP50(B)", 0.0))
                map5095 = float(metrics.get("metrics/mAP50-95(B)", 0.0))

                tm = TrainingMetric(
                    job_id=job_id,
                    epoch=epoch,
                    train_loss=round(train_loss, 5),
                    val_loss=None,
                    precision=round(prec, 5),
                    recall=round(rec, 5),
                    f1_score=round(f1, 5),
                    map50=round(map50, 5),
                    map50_95=round(map5095, 5),
                )
                db_inner.add(tm)
                if j:
                    j.current_epoch = epoch
                    j.duration_sec = int(time.time() - started)
                db_inner.commit()
                _publish(
                    job_id,
                    {
                        "type": "metric",
                        "metric": {
                            "epoch": epoch,
                            "train_loss": tm.train_loss,
                            "val_loss": tm.val_loss,
                            "precision": tm.precision,
                            "recall": tm.recall,
                            "f1_score": tm.f1_score,
                            "map50": tm.map50,
                            "map50_95": tm.map50_95,
                            "recorded_at": tm.recorded_at.isoformat(),
                        },
                    },
                )
            finally:
                db_inner.close()

        model.add_callback("on_fit_epoch_end", on_epoch_end)
        save_dir = settings.models_dir / job_id
        save_dir.mkdir(parents=True, exist_ok=True)
        model.train(
            data=str(data_yaml),
            epochs=job.epochs,
            batch=job.batch_size,
            imgsz=job.image_size,
            lr0=job.learning_rate,
            device=job.device,
            project=str(save_dir),
            name="run",
            exist_ok=True,
        )

        best_pt = save_dir / "run" / "weights" / "best.pt"
        job.status = "completed"
        job.artifact_path = str(best_pt) if best_pt.exists() else None
        job.duration_sec = int(time.time() - started)

        # Register trained ModelVersion in PostgreSQL
        if best_pt.exists():
            parent_name = f"battguard-{job.architecture}{job.model_size}"
            parent = db.query(ModelRecord).filter(ModelRecord.name == parent_name).one_or_none()
            if not parent:
                parent = ModelRecord(name=parent_name, architecture=f"{job.architecture}{job.model_size}")
                db.add(parent)
                db.flush()
            mv = ModelVersion(
                model_id=parent.id,
                training_job_id=job.id,
                version=f"v-{job.id[:8]}",
                dataset_version=ds_version.version,
                artifact_path=str(best_pt),
                deployment_status="staged",
                file_size_bytes=best_pt.stat().st_size,
                training_config={
                    "epochs": job.epochs,
                    "batch_size": job.batch_size,
                    "image_size": job.image_size,
                    "learning_rate": job.learning_rate,
                    "device": job.device,
                },
            )
            db.add(mv)

        db.commit()
        _publish(job_id, {"type": "status", "status": "completed"})
        return {"status": "completed", "artifact_path": job.artifact_path}
    except Exception as exc:
        job = db.get(TrainingJob, job_id)
        if job:
            job.status = "failed"
            job.error_message = str(exc)
            job.duration_sec = int(time.time() - started)
            db.commit()
        _publish(job_id, {"type": "log", "log": f"Training failed: {exc}"})
        return {"status": "failed", "error": str(exc)}
    finally:
        db.close()
