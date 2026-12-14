@echo off
setlocal
cd /d "%~dp0"
set "STUDIO_PY=voice-studio\.venv\Scripts\python.exe"
set "CHECK_PY=import struct, sys; sys.exit(0 if sys.version_info[:2] == (3, 12) and struct.calcsize('P') == 8 else 1)"

if exist "%STUDIO_PY%" goto verify_env
py -3.12 -c "%CHECK_PY%" >nul 2>&1
if not errorlevel 1 goto create_with_launcher
python -c "%CHECK_PY%" >nul 2>&1
if not errorlevel 1 goto create_with_python
echo [ERROR] Install 64-bit Python 3.12 for Windows, then reopen START-AMD.bat.
echo https://www.python.org/downloads/windows/
goto failed

:create_with_launcher
echo Creating the studio's Python environment...
py -3.12 -m venv voice-studio\.venv
if errorlevel 1 goto failed
goto verify_env

:create_with_python
echo Creating the studio's Python environment...
python -m venv voice-studio\.venv
if errorlevel 1 goto failed

:verify_env
"%STUDIO_PY%" -c "%CHECK_PY%"
if errorlevel 1 goto broken_env
"%STUDIO_PY%" -u voice-studio\setup_amd.py
if errorlevel 1 goto failed

powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 8776 -State Listen -ErrorAction SilentlyContinue) { exit 1 }"
if errorlevel 1 (
  echo [ERROR] Port 8776 is already in use. Close the previous Voice Studio terminal before restarting.
  echo Do not terminate an active audio render.
  goto failed
)
echo Open http://127.0.0.1:8776 when the server is ready.
"%STUDIO_PY%" voice-studio\studio.py --amd
if errorlevel 1 goto failed
exit /b 0

:broken_env
echo [ERROR] The studio's Python environment cannot run 64-bit Python 3.12.
echo Rename the voice-studio\.venv folder and reopen START-AMD.bat to recreate it.

:failed
pause
exit /b 1
