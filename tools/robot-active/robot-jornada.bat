@echo off
REM Robot de Active en modo jornada: una pasada por hora, de lunes a viernes entre las 7:00 y las 16:00.
REM Inicia sesion solo con el acceso guardado (robot-clave.bat). Se cierra solo a las 16:30.
cd /d "%~dp0"
if not exist node_modules\playwright-core call npm install --no-audit --no-fund
node descargar.mjs jornada %1
if /i not "%~1"=="auto" pause
