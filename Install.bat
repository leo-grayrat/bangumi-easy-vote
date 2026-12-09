@echo off
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows-runtime.ps1" -Mode Install %*
set "rc=%errorlevel%"
if not defined CI pause
exit /b %rc%
