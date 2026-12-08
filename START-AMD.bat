@echo off
setlocal
cd /d "%~dp0"
set "STUDIO_PY=voice-studio\.venv\Scripts\python.exe"
if not exist "%STUDIO_PY%" goto setup
"%STUDIO_PY%" -c "import qwen_tts, fastapi, uvicorn; import torch; raise SystemExit(not (torch.version.hip and torch.cuda.is_available()))"
if errorlevel 1 goto setup
echo Open http://127.0.0.1:8776 when the server is ready.
"%STUDIO_PY%" voice-studio\studio.py --amd
if errorlevel 1 pause
exit /b

:setup
echo The studio needs the Windows AMD GPU setup. Follow the top section of README.md.
pause
exit /b 1
