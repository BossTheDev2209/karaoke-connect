"""Pure helpers for the mpv JSON-IPC bridge (no I/O besides filesystem lookups)."""
import json
import os
import re
import shutil
import sys
from pathlib import Path

PIPE_NAME = r"\\.\pipe\mpvsocket"
_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")


def validate_video_id(v: str) -> str:
    if not isinstance(v, str) or not _VIDEO_ID.fullmatch(v):
        raise ValueError("invalid YouTube video id")
    return v


def youtube_url(video_id: str) -> str:
    return f"https://www.youtube.com/watch?v={validate_video_id(video_id)}"


def pitch_scale(semitones) -> float:
    if not isinstance(semitones, int) or isinstance(semitones, bool) or not -6 <= semitones <= 6:
        raise ValueError("semitones must be an integer from -6 to 6")
    return 2 ** (semitones / 12)


def encode_command(cmd: list, request_id: int) -> bytes:
    return (json.dumps({"command": cmd, "request_id": request_id}) + "\n").encode()


def exe_dir() -> Path:
    # PyInstaller onefile: sys.executable is the .exe; dev: the script folder
    return Path(sys.executable).parent if getattr(sys, "frozen", False) else Path(__file__).parent


def find_binary(name: str, base: Path | None = None) -> str | None:
    local = (base or exe_dir()) / f"{name}.exe"
    return str(local) if local.exists() else shutil.which(name)


def mpv_args(mpv: str, ytdlp: str | None) -> list[str]:
    args = [mpv, "--no-video", "--ao=wasapi", "--audio-exclusive=yes", "--ytdl-format=bestaudio",
            "--idle=yes", "--no-terminal", "--keep-open=no", f"--input-ipc-server={PIPE_NAME}",
            "--af=@pitch:rubberband=pitch-scale=1.0"]
    test_ao = os.environ.get("KC_BRIDGE_TEST_AO")  # dev/test only (e.g. "null"): no audio device, no exclusive mode
    if test_ao:
        args = [a for a in args if not a.startswith(("--ao=", "--audio-exclusive="))] + [f"--ao={test_ao}"]
    if ytdlp:
        args.append(f"--script-opts=ytdl_hook-ytdl_path={ytdlp}")
    return args
