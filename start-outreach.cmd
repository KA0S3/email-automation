@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 or later, then run this launcher again.
  pause
  exit /b 1
)
node -e "if (Number(process.versions.node.split('.')[0]) < 24) process.exit(1)"
if errorlevel 1 (
  echo Update to Node.js 24 or later, then run this launcher again.
  pause
  exit /b 1
)
if not exist node_modules\nodemailer (
  call npm ci
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
title Outreach Control
node -e "fetch('http://localhost:4317/api/state',{headers:{'x-outreach-desk':'1'},signal:AbortSignal.timeout(1500)}).then(async r=>{if (!r.ok || !(await r.json()).messageTools) process.exitCode=1}).catch(()=>process.exitCode=1)"
if not errorlevel 1 (
  echo Outreach Control is already running. Opening its dashboard.
  start "" "http://localhost:4317"
  exit /b 0
)
echo Keep this window open or minimized while sending.
echo Open http://localhost:4317 once the app says it is ready.
echo The Monitor's Server live indicator confirms the app is reachable.
if /i "%~1"=="--open-dashboard" (
  node --env-file-if-exists=.env server.mjs --open-dashboard
) else (
  node --env-file-if-exists=.env server.mjs
)
set "OUTREACH_EXIT=%ERRORLEVEL%"
echo.
echo Outreach Control stopped ^(exit code %OUTREACH_EXIT%^). Sending from this process has stopped.
pause
exit /b %OUTREACH_EXIT%
