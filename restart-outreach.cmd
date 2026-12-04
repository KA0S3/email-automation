@echo off
setlocal
cd /d "%~dp0"
title Restart Outreach Control
powershell.exe -NoProfile -File "%~dp0stop-outreach.ps1"
if errorlevel 1 (
  pause
  exit /b 1
)
call "%~dp0start-outreach.cmd" --open-dashboard
exit /b %ERRORLEVEL%
