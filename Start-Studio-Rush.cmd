@echo off
cd /d "%~dp0"
if not exist "dist\server\index.js" (
  call npm ci --no-audit --no-fund || goto done
  call npm run build || goto done
)
node scripts\venue.mjs
:done
pause
