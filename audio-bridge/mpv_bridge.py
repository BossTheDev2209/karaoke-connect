"""KaraokeConnect audio bridge: local FastAPI server driving mpv (WASAPI exclusive) over a named pipe."""
import atexit
import itertools
import json
import logging
import logging.handlers
import os
import socket
import subprocess
import sys
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, StrictBool, StrictInt

from mpv_ipc import (
    PIPE_NAME, encode_command, find_binary, mpv_args, pitch_scale, validate_video_id, youtube_url,
)

VERSION = "0.1.0"
HOST = "127.0.0.1"  # never 0.0.0.0: any web page can reach loopback
PORT = 8765
log = logging.getLogger("bridge")


class MpvUnavailable(Exception):
    pass


class MpvTimeout(Exception):
    """mpv did not answer in time; the hung process was killed and respawns on the next command."""


CMD_TIMEOUT = 3.0  # seconds per IPC round trip
PITCH_AF = "@pitch:rubberband=pitch-scale={}"


def _open_pipe():
    # blocking sync pipe I/O under one lock; MpvManager._roundtrip bounds each call with a kill-watchdog.
    deadline = time.monotonic() + 3
    while True:
        try:
            return open(PIPE_NAME, "r+b", buffering=0)
        except OSError:
            if time.monotonic() > deadline:
                raise
            time.sleep(0.1)


class MpvManager:
    """Owns one mpv process + its IPC pipe. Spawns lazily on first command."""

    def __init__(self, mpv_path=None, ytdlp_path=None, popen=subprocess.Popen, opener=_open_pipe):
        self.mpv_path = mpv_path or find_binary("mpv")
        self.ytdlp_path = ytdlp_path or find_binary("yt-dlp")
        self._popen, self._opener = popen, opener
        self._lock = threading.RLock()
        self.cmd_timeout = CMD_TIMEOUT
        self._ids = itertools.count(1)
        self._proc = None
        self._pipe = None
        self.current_video_id = None
        self.ended_video_id = None

    mpv_found = property(lambda self: bool(self.mpv_path))
    ytdlp_found = property(lambda self: bool(self.ytdlp_path))

    def _spawn(self):
        if not self.mpv_path:
            raise MpvUnavailable("mpv.exe not found (place it beside the bridge exe or on PATH)")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        self._proc = self._popen(mpv_args(self.mpv_path, self.ytdlp_path), creationflags=flags,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            self._pipe = self._opener()
        except OSError as e:
            raise MpvUnavailable(f"mpv IPC pipe unavailable: {e}") from e
        self.current_video_id = None

    def respawn(self):
        log.warning("respawning mpv")
        self.shutdown()
        self._spawn()

    def _record_event(self, ev: dict):
        if ev.get("event") == "end-file" and ev.get("reason") == "eof":
            self.ended_video_id = self.current_video_id

    def _roundtrip(self, cmd):
        rid = next(self._ids)
        timed_out = threading.Event()
        proc = self._proc

        def hung():  # killing mpv closes the pipe, which unblocks the pending read/write
            timed_out.set()
            proc.kill()

        timer = threading.Timer(self.cmd_timeout, hung)
        timer.start()
        try:
            self._pipe.write(encode_command(cmd, rid))
            while True:
                line = self._pipe.readline()
                if not line:
                    raise BrokenPipeError("mpv closed the pipe")
                msg = json.loads(line)
                if "event" in msg:
                    self._record_event(msg)
                elif msg.get("request_id") == rid:
                    return msg
        except (BrokenPipeError, OSError, ValueError):
            if timed_out.is_set():
                raise MpvTimeout(f"mpv did not answer {cmd[0]} within {self.cmd_timeout}s") from None
            raise
        finally:
            timer.cancel()

    def command(self, cmd: list) -> dict:
        with self._lock:
            if self._proc is None or self._proc.poll() is not None or self._pipe is None:
                self.respawn() if self._proc is not None else self._spawn()
            try:
                return self._roundtrip(cmd)
            except MpvTimeout:
                raise  # not retried: the caller gets a 504 and the next command respawns mpv
            except (BrokenPipeError, OSError, ValueError):
                self.respawn()
                try:
                    return self._roundtrip(cmd)
                except MpvTimeout:
                    raise
                except (BrokenPipeError, OSError, ValueError) as e:
                    raise MpvUnavailable(f"mpv IPC failed after respawn: {e}") from e

    def get(self, prop: str):
        r = self.command(["get_property", prop])
        return r.get("data") if r.get("error") == "success" else None

    def take_ended(self) -> bool:
        with self._lock:
            ended = self.ended_video_id is not None and self.ended_video_id == self.current_video_id
            self.ended_video_id = None
            return ended

    def shutdown(self):
        with self._lock:
            proc, pipe, self._proc, self._pipe = self._proc, self._pipe, None, None
            if pipe is not None:
                try:
                    pipe.write(encode_command(["quit"], next(self._ids)))
                except (OSError, ValueError):
                    pass
            if proc is not None:
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.terminate()
                    try:
                        proc.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        proc.kill()
            if pipe is not None:
                try:
                    pipe.close()
                except OSError:
                    pass


manager = MpvManager()
atexit.register(lambda: manager.shutdown())


def get_manager() -> MpvManager:
    return manager


@asynccontextmanager
async def lifespan(_app):
    yield
    get_manager().shutdown()


app = FastAPI(title="KaraokeConnect Audio Bridge", version=VERSION, lifespan=lifespan)
DEFAULT_ORIGINS = "http://localhost:8080,https://karaoke-connect.vercel.app"  # dev server + production
ORIGINS = [o.strip() for o in os.environ.get("KC_BRIDGE_ORIGINS", DEFAULT_ORIGINS).split(",") if o.strip()]
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["GET", "POST"], allow_headers=["content-type"],
                   allow_private_network=True)


@app.middleware("http")
async def reject_cross_site_post(request: Request, call_next):
    origin = request.headers.get("origin")
    if request.method == "POST" and origin and origin not in ORIGINS:
        # CORS only hides responses; a "simple" cross-site POST would still execute, so reject it here
        from fastapi.responses import JSONResponse
        return JSONResponse({"detail": "origin not allowed"}, status_code=403)
    return await call_next(request)


@app.exception_handler(MpvUnavailable)
async def _unavailable(_req, exc):
    from fastapi.responses import JSONResponse
    return JSONResponse({"detail": str(exc)}, status_code=503)


@app.exception_handler(MpvTimeout)
async def _timeout(_req, exc):
    from fastapi.responses import JSONResponse
    return JSONResponse({"detail": str(exc)}, status_code=504)


class PlayBody(BaseModel):
    videoId: str
    start: float = Field(0, ge=0, allow_inf_nan=False)
    paused: StrictBool = False
    volume: float = Field(100, ge=0, le=100, allow_inf_nan=False)
    muted: StrictBool = False


class VolumeBody(BaseModel):
    volume: float = Field(ge=0, le=100, allow_inf_nan=False)
    muted: StrictBool


class PauseBody(BaseModel):
    paused: StrictBool


class SeekBody(BaseModel):
    time: float = Field(ge=0, allow_inf_nan=False)


class PitchBody(BaseModel):
    semitones: StrictInt


def _ok(reply: dict) -> dict:
    if reply.get("error") != "success":
        raise HTTPException(502, f"mpv: {reply.get('error')}")
    return {"ok": True}


@app.get("/health")
def health(m: MpvManager = Depends(get_manager)):
    return {"ok": True, "version": VERSION, "mpv": m.mpv_found, "ytdlp": m.ytdlp_found, "exclusive": True}


def _set_volume(m: MpvManager, volume: float, muted: bool):
    _ok(m.command(["set_property", "volume", volume]))
    _ok(m.command(["set_property", "mute", muted]))


@app.post("/volume")
def volume(body: VolumeBody, m: MpvManager = Depends(get_manager)):
    _set_volume(m, body.volume, body.muted)
    return {"ok": True}


@app.post("/play")
def play(body: PlayBody, m: MpvManager = Depends(get_manager)):
    try:
        url = youtube_url(body.videoId)  # validates; the URL is built here, never taken from the client
    except ValueError as e:
        raise HTTPException(422, str(e))
    # every song starts at the original key (the UI resets its pitch control on song change too)
    _ok(m.command(["set_property", "af", PITCH_AF.format(1.0)]))
    # loadfile's option arg moved (mpv 0.38 added an index arg), so pass start via the property: valid on all versions
    _ok(m.command(["set_property", "start", f"+{body.start}"]))
    # sent with every song so a respawned mpv never plays at full volume over the user's setting
    _set_volume(m, body.volume, body.muted)
    _ok(m.command(["loadfile", url, "replace"]))
    m.current_video_id = validate_video_id(body.videoId)
    m.ended_video_id = None
    m.command(["set_property", "pause", body.paused])
    return {"ok": True}


@app.post("/pause")
def pause(body: PauseBody, m: MpvManager = Depends(get_manager)):
    return _ok(m.command(["set_property", "pause", body.paused]))


@app.post("/seek")
def seek(body: SeekBody, m: MpvManager = Depends(get_manager)):
    duration = m.get("duration")
    t = min(body.time, float(duration)) if duration else body.time
    return _ok(m.command(["seek", t, "absolute+exact"]))


@app.post("/pitch")
def pitch(body: PitchBody, m: MpvManager = Depends(get_manager)):
    try:
        scale = pitch_scale(body.semitones)
    except ValueError as e:
        raise HTTPException(422, str(e))
    # set_property af also works while idle/loading, where af-command fails with "error running command"
    _ok(m.command(["set_property", "af", PITCH_AF.format(scale)]))
    return {"ok": True, "semitones": body.semitones}


@app.post("/stop")
def stop(m: MpvManager = Depends(get_manager)):
    m.command(["stop"])
    m.current_video_id = None
    return {"ok": True}


@app.get("/status")
def status(m: MpvManager = Depends(get_manager)):
    return {
        "videoId": m.current_video_id,
        "timePos": m.get("time-pos"),  # None while idle (mpv answers "property unavailable")
        "duration": m.get("duration"),
        "paused": bool(m.get("pause")),
        "idle": bool(m.get("idle-active")),
        "ended": m.take_ended(),
    }


def _setup_logging():
    d = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "KaraokeConnect"
    d.mkdir(parents=True, exist_ok=True)
    h = logging.handlers.RotatingFileHandler(d / "bridge.log", maxBytes=1_000_000, backupCount=2, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logging.basicConfig(level=logging.INFO, handlers=[h], force=True)


def _port_in_use(host: str, port: int) -> bool:
    with socket.socket() as s:
        try:
            s.bind((host, port))
            return False
        except OSError:
            return True


LAUNCH_PROTOCOL = "kcbridge"  # the web app opens kcbridge://start from its settings switch


def register_launch_protocol(exe: str, reg=None):
    """Per-user (no admin) link handler. No "%1": nothing from a web page reaches the command line."""
    if reg is None:
        import winreg as reg
    root = "Software\\Classes\\" + LAUNCH_PROTOCOL
    with reg.CreateKey(reg.HKEY_CURRENT_USER, root) as key:
        reg.SetValueEx(key, None, 0, reg.REG_SZ, "URL:KaraokeConnect Audio Bridge")
        reg.SetValueEx(key, "URL Protocol", 0, reg.REG_SZ, "")
    with reg.CreateKey(reg.HKEY_CURRENT_USER, root + "\\shell\\open\\command") as key:
        reg.SetValueEx(key, None, 0, reg.REG_SZ, f'"{exe}"')


def main(host: str = HOST, port: int = PORT):
    import uvicorn
    _setup_logging()
    if getattr(sys, "frozen", False):  # only the built exe; running from source leaves the registry alone
        try:
            register_launch_protocol(sys.executable)
        except OSError:
            log.exception("could not register the %s:// link", LAUNCH_PROTOCOL)
    if _port_in_use(host, port):
        log.error("port %s:%s already in use (is another bridge running?)", host, port)
        sys.exit(1)
    log.info("starting bridge %s on %s:%s, mpv=%s yt-dlp=%s origins=%s",
             VERSION, host, port, manager.mpv_path, manager.ytdlp_path, ORIGINS)
    try:
        # log_config=None: uvicorn's default config writes to a stdout that is None under --noconsole
        uvicorn.run(app, host=host, port=port, log_config=None)
    except BaseException:
        log.exception("bridge crashed")
        sys.exit(1)


if __name__ == "__main__":
    main()
