# KaraokeConnect Audio Bridge

Local Windows helper that plays the current song through **mpv in WASAPI exclusive mode** (bit-perfect, no Windows mixer). The web app uses it only on the `player` device; if the bridge is not running, the app plays through the browser as before.

It is a small FastAPI server on `http://127.0.0.1:8765` (loopback only) that controls mpv over the named pipe `\\.\pipe\mpvsocket`.

## Requirements

Get both from their official sources only:

- `mpv.exe`: https://mpv.io/installation/ (Windows builds)
- `yt-dlp.exe`: https://github.com/yt-dlp/yt-dlp/releases/latest

Put `mpv.exe` and `yt-dlp.exe` in the same folder as `KaraokeConnect-AudioBridge.exe`. If they are not there, the bridge looks on `PATH`.

## Build

```powershell
.\build.ps1
```

Creates `.venv`, installs requirements, runs the tests, and builds `dist\KaraokeConnect-AudioBridge.exe` (PyInstaller `--onefile --noconsole`).

Run from source instead: `.\.venv\Scripts\python mpv_bridge.py`.

## Configuration

`KC_BRIDGE_ORIGINS`: comma-separated list of web origins allowed to call the bridge (CORS). Default `http://localhost:8080,https://karaoke-connect.vercel.app`. Setting it replaces the default, so list every origin you need:

```powershell
$env:KC_BRIDGE_ORIGINS = "http://localhost:8080,https://karaoke-connect-git-my-branch.vercel.app"
.\dist\KaraokeConnect-AudioBridge.exe
```

`KC_BRIDGE_TEST_AO` (dev/test only): audio output driver passed to mpv instead of exclusive WASAPI, e.g. `$env:KC_BRIDGE_TEST_AO = "null"` plays silently without touching the audio device. Unset by default.

Only an 11-character YouTube video id is accepted by `/play`; the bridge builds the URL itself.

## Check it works

```powershell
curl.exe -s http://127.0.0.1:8765/health
curl.exe -s http://127.0.0.1:8765/status
```

`/health` reports whether `mpv` and `ytdlp` were found.

**Verify exclusive mode:** play a song from the app (or `POST /play` with `{"videoId":"..."}`). While it plays, sound from other apps (browser tabs, notifications) is blocked, because mpv holds the audio device exclusively. When the song stops or the bridge exits, other apps get sound back.

## Start it from the web app

Run the exe once by hand. It registers a `kcbridge://` link for your Windows user (`HKCU\Software\Classes\kcbridge`, no admin rights), and from then on turning on **Bit-Perfect Audio** in Room settings starts it; the browser asks before opening it. If you move the exe, run it once again from the new place. To remove the link:

```powershell
Remove-Item -Recurse HKCU:\Software\Classes\kcbridge
```

## Stop it

There is no window. Either end `KaraokeConnect-AudioBridge.exe` in Task Manager, or:

```powershell
curl.exe -s -X POST http://127.0.0.1:8765/stop   # stops playback only
Stop-Process -Name KaraokeConnect-AudioBridge     # exits the bridge (it also closes mpv)
```

## Logs

Because there is no console, everything is logged to `%LOCALAPPDATA%\KaraokeConnect\bridge.log`. If port 8765 is already in use, the bridge logs an error there and exits with a non-zero code.

## Antivirus note

The exe is unsigned and built with PyInstaller `--onefile`; some antivirus tools flag such files as suspicious. Build it yourself from this folder, and add an exclusion if needed.
