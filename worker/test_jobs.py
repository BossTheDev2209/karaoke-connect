from pathlib import Path

import pytest

from jobs import (
    build_separator_args,
    build_ytdlp_args,
    failed_payload,
    pick_instrumental_file,
    ready_payload,
    should_claim_job,
    storage_object_name,
    validate_video_id,
    youtube_watch_url,
)


def test_validate_video_id_rejects_path_tricks() -> None:
    with pytest.raises(ValueError):
        validate_video_id("../secret")
    with pytest.raises(ValueError):
        validate_video_id(" dQw4w9WgXcQ ")


def test_storage_object_name_uses_video_id_and_extension() -> None:
    assert storage_object_name("dQw4w9WgXcQ") == "dQw4w9WgXcQ.mp3"
    assert storage_object_name("abc_DEF-123", "wav") == "abc_DEF-123.wav"


def test_youtube_watch_url_uses_validated_id() -> None:
    assert (
        youtube_watch_url("dQw4w9WgXcQ")
        == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    )


def test_should_claim_only_pending_jobs() -> None:
    assert should_claim_job("pending") is True
    assert should_claim_job("ready") is False
    assert should_claim_job("processing") is False
    assert should_claim_job("failed") is False


def test_command_builders_are_shell_free_and_stable() -> None:
    ytdlp_args = build_ytdlp_args("dQw4w9WgXcQ", Path("job/source.%(ext)s"))
    assert ytdlp_args[0] == "yt-dlp"
    assert "--no-playlist" in ytdlp_args
    assert "bestaudio/best" in ytdlp_args
    assert ytdlp_args[-1] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"

    separator_args = build_separator_args(
        Path("job/source.mp3"),
        Path("job/separated"),
        "UVR-MDX-NET-Inst_HQ_3.onnx",
        Path("models"),
    )
    assert separator_args[0] == "audio-separator"
    assert "--model_filename" in separator_args
    assert "--single_stem" in separator_args
    assert "Instrumental" in separator_args
    assert "--custom_output_names" in separator_args


def test_ready_and_failed_payloads() -> None:
    assert ready_payload("dQw4w9WgXcQ.mp3", "model.onnx") == {
        "status": "ready",
        "instrumental_path": "dQw4w9WgXcQ.mp3",
        "model": "model.onnx",
        "error": "",
    }
    assert failed_payload("line 1\nline 2") == {
        "status": "failed",
        "error": "line 1 line 2",
    }
    assert len(failed_payload("x" * 1200)["error"]) == 1000


def test_pick_instrumental_file_prefers_instrumental_stem() -> None:
    chosen = pick_instrumental_file(
        [
            Path("song_(Vocals).mp3"),
            Path("song_(Instrumental).mp3"),
            Path("notes.txt"),
        ]
    )

    assert chosen == Path("song_(Instrumental).mp3")


def test_pick_instrumental_file_errors_when_separator_has_no_instrumental_audio() -> (
    None
):
    with pytest.raises(FileNotFoundError):
        pick_instrumental_file([Path("readme.txt")])
    with pytest.raises(FileNotFoundError):
        pick_instrumental_file([Path("song_(Vocals).mp3")])
