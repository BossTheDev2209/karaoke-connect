$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Test-Path .venv)) { python -m venv .venv }
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python -m pytest -q
if ($LASTEXITCODE -ne 0) { throw "tests failed" }
.\.venv\Scripts\pyinstaller --onefile --noconsole --name KaraokeConnect-AudioBridge mpv_bridge.py
if ($LASTEXITCODE -ne 0) { throw "pyinstaller failed" }
Write-Host "Built dist\KaraokeConnect-AudioBridge.exe. Place mpv.exe and yt-dlp.exe beside it, or on PATH."
