@echo off
rem Centro de Control CD - instala o actualiza la versión de producción desde git (rama main).
rem Uso:  despliegue\actualizar.bat            (desde la carpeta del proyecto, como administrador si hay servicio)
rem Pasos: respaldo de la base, git pull, dependencias, compilación de la web y reinicio del servicio.
rem Las migraciones de la base se aplican solas al arrancar el servicio.
setlocal
set SERVICIO=CentroControlCD
cd /d "%~dp0.."

echo === 1/5 Respaldo de la base antes de actualizar ===
call npm run db:respaldar --prefix backend
if errorlevel 1 (
  echo ERROR: no se pudo respaldar la base. No se actualiza.
  exit /b 1
)

echo === 2/5 Descargando la ultima version (main) ===
git pull --ff-only origin main
if errorlevel 1 (
  echo ERROR: git pull fallo. Revisa cambios locales en el servidor.
  exit /b 1
)

echo === 3/5 Dependencias ===
call npm ci --no-audit --no-fund --prefix backend || exit /b 1
call npm ci --no-audit --no-fund --prefix frontend || exit /b 1
call npm ci --no-audit --no-fund --prefix tools\robot-active || exit /b 1

echo === 4/5 Compilando la web ===
call npm run build --prefix frontend || exit /b 1

echo === 5/5 Reiniciando el servicio %SERVICIO% ===
sc query %SERVICIO% >nul 2>&1
if errorlevel 1 (
  echo No hay servicio %SERVICIO% instalado. Inicia a mano con despliegue\iniciar-produccion.bat
) else (
  net stop %SERVICIO%
  net start %SERVICIO%
)
echo Listo.
