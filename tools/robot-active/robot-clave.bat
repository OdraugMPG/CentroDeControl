@echo off
REM Guarda o cambia el usuario y la clave de Active que usa el robot para iniciar sesion solo.
REM La clave queda cifrada con Windows, solo para este usuario y este equipo. Ejecutalo de nuevo cuando cambies la clave.
cd /d "%~dp0"
if not exist node_modules\playwright-core call npm install --no-audit --no-fund
node descargar.mjs clave
pause
