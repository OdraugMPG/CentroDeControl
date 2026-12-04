@echo off
REM Robot de descarga del Seguimiento de la actividad del almacen (Active), en tramos de 1 hora.
REM Uso: robot-active.bat 2026-11-14 2026-11-28   (guarda en C:\CENCOSUD\SEG_ALM_ACTIVE)
cd /d "%~dp0"
if not exist node_modules\playwright-core call npm install --no-audit --no-fund
echo.
echo  ROBOT ACTIVE - Seguimiento de la actividad del almacen
echo  Descarga un rango de fechas en tramos de 1 hora a C:\CENCOSUD\SEG_ALM_ACTIVE
echo  Formato de fecha: ANIO-MES-DIA  (ejemplo 2026-10-01). Para un solo dia, la misma fecha en ambas.
echo.
if "%~1"=="" (
  set /p DESDE=  Fecha DESDE ^(ej. 2026-10-01^) y Enter:
  set /p HASTA=  Fecha HASTA ^(ej. 2026-10-31^) y Enter:
) else (
  set DESDE=%~1
  set HASTA=%~2
)
node descargar.mjs %DESDE% %HASTA%
pause
