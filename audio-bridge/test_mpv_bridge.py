import json
import socket
import subprocess

import pytest
from fastapi.testclient import TestClient

import mpv_bridge
from mpv_bridge import MpvManager, MpvUnavailable, app, get_manager
from mpv_ipc import (
    validate_video_id, youtube_url, pitch_scale, encode_command, find_binary, mpv_args, PIPE_NAME,
)

VID = "dQw4w9WgXcQ"


# ---- Task 3.1: pure helpers ----

def test_validate_video_id():
    assert validate_video_id(VID) == VID
    for bad in ["", "short", "dQw4w9WgXcQ&x=1", "../../etc", "a" * 12]:
        with pytest.raises(ValueError):
            validate_video_id(bad)


def test_youtube_url():
    assert youtube_url(VID) == f"https://www.youtube.com/watch?v={VID}"


def test_pitch_scale_bounds():
    assert pitch_scale(0) == 1.0
    assert round(pitch_scale(6), 4) == round(2 ** (6 / 12), 4)
    for bad in [-7, 7, 1.5, True]:
        with pytest.raises(ValueError):
            pitch_scale(bad)


def test_encode_command_is_newline_json():
    assert encode_command(["get_property", "time-pos"], 7) == b'{"command": ["get_property", "time-pos"], "request_id": 7}\n'


def test_find_binary_prefers_base_dir(tmp_path):
    (tmp_path / "mpv.exe").write_bytes(b"")
    assert find_binary("mpv", base=tmp_path) == str(tmp_path / "mpv.exe")


def test_find_binary_falls_back_to_path(tmp_path, monkeypatch):
    monkeypatch.setattr("shutil.which", lambda n: r"C:\tools\mpv.exe" if n == "mpv" else None)
    assert find_binary("mpv", base=tmp_path) == r"C:\tools\mpv.exe"


def test_mpv_args_include_exclusive_and_ipc():
    args = mpv_args(r"C:\x\mpv.exe", r"C:\x\yt-dlp.exe")
    for a in ["--no-video", "--audio-exclusive=yes", "--ao=wasapi", "--ytdl-format=bestaudio", "--idle=yes",
              f"--input-ipc-server={PIPE_NAME}", "--af=@pitch:rubberband=pitch-scale=1.0",
              r"--script-opts=ytdl_hook-ytdl_path=C:\x\yt-dlp.exe"]:
        assert a in args
    assert not any(a.startswith("--script-opts") for a in mpv_args("mpv", None))


def test_mpv_args_test_ao_override(monkeypatch):
    monkeypatch.setenv("KC_BRIDGE_TEST_AO", "null")
    args = mpv_args("mpv", None)
    assert "--ao=null" in args and "--ao=wasapi" not in args and "--audio-exclusive=yes" not in args
    monkeypatch.delenv("KC_BRIDGE_TEST_AO")
    assert "--ao=wasapi" in mpv_args("mpv", None)


def test_register_launch_protocol_takes_no_arguments():
    import contextlib
    from mpv_bridge import register_launch_protocol

    class FakeReg:
        HKEY_CURRENT_USER, REG_SZ = "HKCU", 1
        values = {}

        def CreateKey(self, hive, path):
            return contextlib.nullcontext((hive, path))

        def SetValueEx(self, key, name, _reserved, _type, value):
            self.values[(*key, name)] = value

    reg = FakeReg()
    register_launch_protocol(r"C:\x y\bridge.exe", reg=reg)
    root = r"Software\Classes\kcbridge"
    assert reg.values[("HKCU", root, "URL Protocol")] == ""
    assert reg.values[("HKCU", root + r"\shell\open\command", None)] == r'"C:\x y\bridge.exe"'


# ---- Task 3.2: endpoints with a fake manager ----

class FakeManager:
    mpv_found = True
    ytdlp_found = True

    def __init__(self):
        self.calls = []
        self.props = {}
        self.current_video_id = None
        self.ended_video_id = None

    def command(self, cmd):
        self.calls.append(cmd)
        if cmd[0] == "loadfile":
            self.current_video_id = cmd[1].rsplit("=", 1)[1]
        if cmd[0] == "stop":
            self.current_video_id = None
        return {"error": "success"}

    def get(self, prop):
        return self.props.get(prop)

    def take_ended(self):
        v, self.ended_video_id = self.ended_video_id, None
        return v is not None and v == self.current_video_id

    def shutdown(self):
        pass


@pytest.fixture
def fake():
    f = FakeManager()
    app.dependency_overrides[get_manager] = lambda: f
    yield f
    app.dependency_overrides.clear()


@pytest.fixture
def client(fake):
    with TestClient(app) as c:
        yield c


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"ok": True, "version": mpv_bridge.VERSION, "mpv": True, "ytdlp": True, "exclusive": True}


@pytest.mark.parametrize("bad", ["short", "dQw4w9WgXcQ&x=1", "../../etc", ""])
def test_play_bad_id_422(client, fake, bad):
    assert client.post("/play", json={"videoId": bad}).status_code == 422
    assert fake.calls == []


def test_play_missing_or_bad_body_422(client, fake):
    assert client.post("/play", json={}).status_code == 422
    assert client.post("/play", json={"videoId": VID, "start": -1}).status_code == 422
    assert fake.calls == []


def test_play_ok(client, fake):
    r = client.post("/play", json={"videoId": VID, "start": 12.5, "paused": True})
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert fake.calls == [
        ["set_property", "af", "@pitch:rubberband=pitch-scale=1.0"],  # new song starts at the original key
        ["set_property", "start", "+12.5"],  # version-agnostic: no option arg on loadfile
        ["set_property", "volume", 100.0],
        ["set_property", "mute", False],
        ["loadfile", f"https://www.youtube.com/watch?v={VID}", "replace"],
        ["set_property", "pause", True],
    ]


def test_pause_seek_stop(client, fake):
    assert client.post("/pause", json={"paused": True}).status_code == 200
    assert fake.calls[-1] == ["set_property", "pause", True]
    assert client.post("/seek", json={"time": 30}).status_code == 200
    assert fake.calls[-1] == ["seek", 30.0, "absolute+exact"]
    fake.props["duration"] = 100.0
    client.post("/seek", json={"time": 500})
    assert fake.calls[-1] == ["seek", 100.0, "absolute+exact"]
    assert client.post("/seek", json={"time": -1}).status_code == 422
    assert client.post("/stop").status_code == 200
    assert fake.calls[-1] == ["stop"]


def test_volume(client, fake):
    assert client.post("/volume", json={"volume": 40, "muted": True}).status_code == 200
    assert fake.calls == [["set_property", "volume", 40.0], ["set_property", "mute", True]]
    assert client.post("/volume", json={"volume": 101, "muted": False}).status_code == 422
    assert len(fake.calls) == 2


def test_play_applies_volume_before_loading(client, fake):
    client.post("/play", json={"videoId": VID, "volume": 30, "muted": True})
    names = [c[:2] for c in fake.calls]
    assert names.index(["set_property", "mute"]) < [c[0] for c in fake.calls].index("loadfile")
    assert ["set_property", "volume", 30.0] in fake.calls


def test_pitch(client, fake):
    assert client.post("/pitch", json={"semitones": 7}).status_code == 422
    assert client.post("/pitch", json={"semitones": 1.5}).status_code == 422
    assert fake.calls == []
    r = client.post("/pitch", json={"semitones": -3})
    assert r.status_code == 200 and r.json() == {"ok": True, "semitones": -3}
    assert fake.calls[-1] == ["set_property", "af", f"@pitch:rubberband=pitch-scale={2 ** (-3 / 12)}"]


def test_status_idle_error_is_null(client):
    s = client.get("/status").json()
    assert s == {"videoId": None, "timePos": None, "duration": None, "paused": False, "idle": False, "ended": False}


def test_status_idle_true(client, fake):
    fake.props["idle-active"] = True
    s = client.get("/status").json()
    assert s["idle"] is True and s["timePos"] is None


def test_status_ended_once(client, fake):
    fake.current_video_id = VID
    fake.ended_video_id = VID
    assert client.get("/status").json()["ended"] is True
    assert client.get("/status").json()["ended"] is False


def test_cors_preflight_allowed_and_pna(client):
    h = {"Origin": "http://localhost:8080", "Access-Control-Request-Method": "POST",
         "Access-Control-Request-Headers": "content-type", "Access-Control-Request-Private-Network": "true"}
    r = client.options("/play", headers=h)
    assert r.status_code == 200  # a browser rejects any non-2xx preflight, whatever the headers say
    assert r.headers["access-control-allow-origin"] == "http://localhost:8080"
    assert r.headers["access-control-allow-private-network"] == "true"


def test_production_origin_allowed_by_default(client, fake):
    h = {"Origin": "https://karaoke-connect.vercel.app"}
    r = client.post("/stop", headers=h)
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == h["Origin"]


def test_cross_site_simple_post_rejected(client, fake):
    r = client.post("/stop", headers={"Origin": "https://evil.example", "Content-Type": "text/plain"}, content="{}")
    assert r.status_code == 403 and fake.calls == []
    assert client.post("/stop", headers={"Origin": "http://localhost:8080"}).status_code == 200


def test_cors_preflight_evil_origin(client):
    h = {"Origin": "https://evil.example", "Access-Control-Request-Method": "POST",
         "Access-Control-Request-Private-Network": "true"}
    r = client.options("/play", headers=h)
    assert r.status_code == 400
    assert "access-control-allow-origin" not in r.headers


def test_manager_unavailable_503(client, fake):
    def boom(cmd):
        raise MpvUnavailable("mpv not found")
    fake.command = boom
    assert client.post("/stop").status_code == 503


# ---- Task 3.2: real MpvManager with fake process/pipe ----

class FakePipe:
    def __init__(self, fail_write=False):
        self.fail_write = fail_write
        self.replies = []
        self.closed = False

    def write(self, data):
        if self.fail_write:
            self.fail_write = False
            raise BrokenPipeError()
        req = json.loads(data)
        self.replies.append(json.dumps({"error": "success", "data": 42.0, "request_id": req["request_id"]}).encode() + b"\n")

    def readline(self):
        return self.replies.pop(0)

    def close(self):
        self.closed = True


class FakeProc:
    def __init__(self):
        self.terminated = self.killed = False
        self.alive = True

    def poll(self):
        return None if self.alive else 1

    def terminate(self):
        self.terminated = True
        self.alive = False

    def kill(self):
        self.killed = True
        self.alive = False

    def wait(self, timeout=None):
        if self.alive:
            raise subprocess.TimeoutExpired("mpv", timeout)
        return 1


def make_manager(pipes):
    procs = []
    mgr = MpvManager(
        mpv_path="mpv", ytdlp_path=None,
        popen=lambda *a, **k: procs.append(FakeProc()) or procs[-1],
        opener=lambda: pipes.pop(0),
    )
    return mgr, procs


def test_manager_respawns_once_on_broken_pipe():
    mgr, procs = make_manager([FakePipe(fail_write=True), FakePipe()])
    assert mgr.command(["get_property", "time-pos"])["data"] == 42.0
    assert len(procs) == 2 and procs[0].terminated


def test_manager_hung_mpv_times_out_and_respawns():
    import threading
    gate = threading.Event()

    class HungPipe(FakePipe):
        def readline(self):
            gate.wait(5)  # blocks like a hung mpv until the watchdog kills the process
            return b""

    mgr, procs = make_manager([HungPipe(), FakePipe()])
    mgr.cmd_timeout = 0.2
    orig_kill = FakeProc.kill
    FakeProc.kill = lambda self: (orig_kill(self), gate.set())
    try:
        with pytest.raises(mpv_bridge.MpvTimeout):
            mgr.command(["get_property", "time-pos"])
    finally:
        FakeProc.kill = orig_kill
    assert procs[0].killed
    assert mgr.command(["stop"])["error"] == "success" and len(procs) == 2


def test_timeout_maps_to_504(client, fake):
    def hung(cmd):
        raise mpv_bridge.MpvTimeout("slow")
    fake.command = hung
    assert client.post("/stop").status_code == 504


def test_manager_second_failure_raises_unavailable():
    mgr, _ = make_manager([FakePipe(fail_write=True), FakePipe(fail_write=True)])
    with pytest.raises(MpvUnavailable):
        mgr.command(["stop"])


def test_manager_respawns_dead_process():
    mgr, procs = make_manager([FakePipe(), FakePipe()])
    mgr.command(["stop"])
    procs[0].alive = False
    mgr.command(["stop"])
    assert len(procs) == 2


def test_manager_get_error_is_none():
    pipe = FakePipe()
    pipe.write = lambda data: pipe.replies.append(json.dumps(
        {"error": "property unavailable", "request_id": json.loads(data)["request_id"]}).encode() + b"\n")
    mgr, _ = make_manager([pipe])
    assert mgr.get("time-pos") is None


def test_manager_end_file_events():
    mgr, _ = make_manager([])
    mgr.current_video_id = VID
    mgr._record_event({"event": "end-file", "reason": "stop"})
    assert mgr.take_ended() is False
    mgr._record_event({"event": "end-file", "reason": "eof"})
    assert mgr.take_ended() is True
    assert mgr.take_ended() is False


def test_manager_stale_end_for_other_video_not_reported():
    mgr, _ = make_manager([])
    mgr.current_video_id = VID
    mgr._record_event({"event": "end-file", "reason": "eof"})
    mgr.current_video_id = "AAAAAAAAAAA"
    assert mgr.take_ended() is False


def test_manager_shutdown_escalates():
    pipe = FakePipe()
    mgr, procs = make_manager([pipe])
    mgr.command(["stop"])
    mgr.shutdown()
    assert procs[0].terminated and pipe.closed


def test_port_in_use_exits_nonzero():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    s.listen()
    try:
        with pytest.raises(SystemExit) as e:
            mpv_bridge.main(port=s.getsockname()[1])
        assert e.value.code != 0
    finally:
        s.close()
