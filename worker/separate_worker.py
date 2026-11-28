"""Poll Supabase karaoke_tracks rows and generate instrumental audio files."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import UTC, datetime, timedelta

from dotenv import load_dotenv
from supabase import Client, create_client

from jobs import (
    build_separator_args,
    build_ytdlp_args,
    failed_payload,
    pick_instrumental_file,
    ready_payload,
    storage_object_name,
    validate_video_id,
)


DEFAULT_BUCKET = "instrumentals"
DEFAULT_MODEL = "UVR-MDX-NET-Inst_HQ_3.onnx"
DEFAULT_POLL_INTERVAL_SECONDS = 5.0
DEFAULT_PROCESSING_TIMEOUT_SECONDS = 60 * 60
DEFAULT_WORK_DIR = Path(tempfile.gettempdir()) / "karaoke-uvr-worker"
TABLE = "karaoke_tracks"


@dataclass(frozen=True)
class Config:
    supabase_url: str
    service_role_key: str
    bucket: str = DEFAULT_BUCKET
    separator_model: str = DEFAULT_MODEL
    poll_interval_seconds: float = DEFAULT_POLL_INTERVAL_SECONDS
    processing_timeout_seconds: float = DEFAULT_PROCESSING_TIMEOUT_SECONDS
    work_dir: Path = DEFAULT_WORK_DIR


def load_config() -> Config:
    load_dotenv()
    supabase_url = os.environ.get("SUPABASE_URL", "").strip()
    service_role_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not supabase_url:
        raise RuntimeError("SUPABASE_URL is required")
    if not service_role_key:
        raise RuntimeError("SUPABASE_SERVICE_ROLE_KEY is required")

    work_dir = os.environ.get("WORK_DIR", "").strip()

    return Config(
        supabase_url=supabase_url,
        service_role_key=service_role_key,
        bucket=os.environ.get("INSTRUMENTALS_BUCKET", DEFAULT_BUCKET).strip()
        or DEFAULT_BUCKET,
        separator_model=os.environ.get("SEPARATOR_MODEL", DEFAULT_MODEL).strip()
        or DEFAULT_MODEL,
        poll_interval_seconds=float(
            os.environ.get("POLL_INTERVAL_SECONDS", str(DEFAULT_POLL_INTERVAL_SECONDS))
        ),
        processing_timeout_seconds=float(
            os.environ.get(
                "PROCESSING_TIMEOUT_SECONDS", str(DEFAULT_PROCESSING_TIMEOUT_SECONDS)
            )
        ),
        work_dir=Path(work_dir or DEFAULT_WORK_DIR).expanduser(),
    )


def run_command(command: list[str], cwd: Path | None = None) -> None:
    logging.info("Running: %s", " ".join(command))
    completed = subprocess.run(
        command,
        cwd=cwd,
        check=False,
        capture_output=True,
        text=True,
    )
    if completed.returncode != 0:
        output = "\n".join(
            part for part in [completed.stdout, completed.stderr] if part
        )
        raise RuntimeError(
            output.strip() or f"Command failed with exit code {completed.returncode}"
        )


def stale_processing_cutoff(config: Config) -> str:
    cutoff = datetime.now(UTC) - timedelta(seconds=config.processing_timeout_seconds)
    return cutoff.isoformat()


def poll_pending_job(client: Client, config: Config) -> dict | None:
    result = (
        client.table(TABLE)
        .select("*")
        .eq("status", "pending")
        .order("created_at")
        .limit(1)
        .execute()
    )
    rows = result.data or []
    if rows:
        return rows[0]

    stale_result = (
        client.table(TABLE)
        .select("*")
        .eq("status", "processing")
        .lt("updated_at", stale_processing_cutoff(config))
        .order("updated_at")
        .limit(1)
        .execute()
    )
    stale_rows = stale_result.data or []
    return stale_rows[0] if stale_rows else None


def claim_job(client: Client, row: dict, config: Config) -> dict | None:
    video_id = str(row["video_id"])
    query = (
        client.table(TABLE)
        .update({"status": "processing", "error": ""})
        .eq("video_id", video_id)
    )
    if row.get("status") == "processing":
        query = query.eq("status", "processing").lt(
            "updated_at", stale_processing_cutoff(config)
        )
    else:
        query = query.eq("status", "pending")

    result = query.execute()
    rows = result.data or []
    return rows[0] if rows else None


def mark_ready(client: Client, video_id: str, path: str, model: str) -> None:
    client.table(TABLE).update(ready_payload(path, model)).eq(
        "video_id", video_id
    ).execute()


def mark_failed(client: Client, video_id: str, error: str) -> None:
    client.table(TABLE).update(failed_payload(error)).eq("video_id", video_id).execute()


def download_audio(video_id: str, job_dir: Path) -> Path:
    source_template = str(job_dir / "source.%(ext)s")
    run_command(build_ytdlp_args(video_id, Path(source_template)))
    matches = sorted(job_dir.glob("source.*"))
    if not matches:
        raise FileNotFoundError("yt-dlp did not produce an audio file")
    return matches[0]


def separate_instrumental(
    audio_path: Path, output_dir: Path, model: str, model_dir: Path
) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    model_dir.mkdir(parents=True, exist_ok=True)
    run_command(build_separator_args(audio_path, output_dir, model, model_dir))
    return pick_instrumental_file(list(output_dir.iterdir()))


def upload_instrumental(
    client: Client, bucket: str, video_id: str, file_path: Path
) -> str:
    object_path = storage_object_name(video_id, file_path.suffix or ".mp3")
    with file_path.open("rb") as file:
        client.storage.from_(bucket).upload(
            path=object_path,
            file=file,
            file_options={"content-type": "audio/mpeg", "upsert": "true"},
        )
    return object_path


def process_job(client: Client, config: Config, row: dict) -> None:
    raw_video_id = str(row["video_id"])
    if row.get("status") == "ready":
        logging.info("Skipping ready job for %s", raw_video_id)
        return

    job_dir = None

    try:
        video_id = validate_video_id(raw_video_id)
        job_dir = config.work_dir / "jobs" / video_id
        model_dir = config.work_dir / "models"
        output_dir = job_dir / "separated"
        if job_dir.exists():
            shutil.rmtree(job_dir)
        job_dir.mkdir(parents=True, exist_ok=True)

        audio_path = download_audio(video_id, job_dir)
        instrumental_path = separate_instrumental(
            audio_path, output_dir, config.separator_model, model_dir
        )
        object_path = upload_instrumental(
            client, config.bucket, video_id, instrumental_path
        )
        mark_ready(client, video_id, object_path, config.separator_model)
        logging.info("Ready: %s -> %s", video_id, object_path)
    except Exception as error:  # noqa: BLE001 - one bad song must not stop worker loop.
        logging.exception("Failed job %s", raw_video_id)
        mark_failed(client, raw_video_id, str(error))
    finally:
        if job_dir is not None:
            shutil.rmtree(job_dir, ignore_errors=True)


def run_once(client: Client, config: Config) -> bool:
    pending = poll_pending_job(client, config)
    if not pending:
        return False

    video_id = str(pending["video_id"])
    claimed = claim_job(client, pending, config)
    if not claimed:
        logging.info("Job %s was claimed by another worker", video_id)
        return True

    process_job(client, config, claimed)
    return True


def run_forever(config: Config) -> None:
    client = create_client(config.supabase_url, config.service_role_key)
    config.work_dir.mkdir(parents=True, exist_ok=True)
    logging.info(
        "Worker started. bucket=%s model=%s", config.bucket, config.separator_model
    )

    while True:
        try:
            did_work = run_once(client, config)
        except Exception:
            logging.exception("Worker loop error")
            did_work = False
        if not did_work:
            time.sleep(config.poll_interval_seconds)


def main() -> int:
    logging.basicConfig(
        level=os.environ.get("LOG_LEVEL", "INFO"),
        format="%(asctime)s %(levelname)s %(message)s",
    )
    try:
        run_forever(load_config())
    except KeyboardInterrupt:
        logging.info("Worker stopped")
        return 0
    except Exception:
        logging.exception("Worker crashed before loop startup")
        return 1


if __name__ == "__main__":
    sys.exit(main())
