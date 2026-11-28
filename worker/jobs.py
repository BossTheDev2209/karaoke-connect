"""Pure helpers for the UVR separation worker."""

from __future__ import annotations

from pathlib import Path
import re


VALID_STATUSES = {"pending", "processing", "ready", "failed"}
VIDEO_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{11}$")
AUDIO_EXTENSIONS = {".flac", ".m4a", ".mp3", ".ogg", ".opus", ".wav", ".webm"}


def validate_video_id(video_id: str) -> str:
    if video_id != video_id.strip() or not VIDEO_ID_PATTERN.fullmatch(video_id):
        raise ValueError("video_id must be an 11-character YouTube id")
    return video_id


def youtube_watch_url(video_id: str) -> str:
    return f"https://www.youtube.com/watch?v={validate_video_id(video_id)}"


def storage_object_name(video_id: str, extension: str = ".mp3") -> str:
    clean_id = validate_video_id(video_id)
    clean_extension = extension if extension.startswith(".") else f".{extension}"
    if not re.fullmatch(r"\.[A-Za-z0-9]+", clean_extension):
        raise ValueError("extension must be a simple file extension")
    return f"{clean_id}{clean_extension.lower()}"


def should_claim_job(status: str) -> bool:
    return status == "pending"


def build_ytdlp_args(video_id: str, output_template: Path) -> list[str]:
    return [
        "yt-dlp",
        "--no-playlist",
        "-f",
        "bestaudio/best",
        "--extract-audio",
        "--audio-format",
        "mp3",
        "-o",
        str(output_template),
        youtube_watch_url(video_id),
    ]


def build_separator_args(
    input_path: Path, output_dir: Path, model: str, model_dir: Path
) -> list[str]:
    return [
        "audio-separator",
        str(input_path),
        "--model_filename",
        model,
        "--single_stem",
        "Instrumental",
        "--output_format",
        "MP3",
        "--output_bitrate",
        "192k",
        "--output_dir",
        str(output_dir),
        "--model_file_dir",
        str(model_dir),
        "--custom_output_names",
        '{"Instrumental":"instrumental"}',
    ]


def ready_payload(path: str, model: str) -> dict[str, str]:
    return {
        "status": "ready",
        "instrumental_path": path,
        "model": model,
        "error": "",
    }


def failed_payload(error: str, limit: int = 1000) -> dict[str, str]:
    clean_error = " ".join(str(error).split())
    if len(clean_error) > limit:
        clean_error = f"{clean_error[: limit - 3]}..."
    return {"status": "failed", "error": clean_error}


def pick_instrumental_file(paths: list[Path]) -> Path:
    audio_files = [path for path in paths if path.suffix.lower() in AUDIO_EXTENSIONS]
    if not audio_files:
        raise FileNotFoundError("audio-separator produced no audio files")

    def score(path: Path) -> tuple[int, str] | None:
        name = path.name.lower()
        if "instrumental" in name:
            return (0, name)
        if "no_vocals" in name or "novocals" in name or "karaoke" in name:
            return (1, name)
        return None

    candidates = [(score(path), path) for path in audio_files]
    ranked = [(rank, path) for rank, path in candidates if rank is not None]
    if not ranked:
        raise FileNotFoundError("audio-separator produced no instrumental audio file")
    return sorted(ranked)[0][1]
