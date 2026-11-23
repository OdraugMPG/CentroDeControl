@echo off
rem Publica el Centro de Control para los usuarios de la red (puerto 8080).
rem Úsalo la primera vez y cada vez que quieras entregar tus actualizaciones:
rem detiene la versión publicada, compila la web con el código actual y la vuelve a levantar.
rem Tu instancia de desarrollo (npm run dev, puertos 3000/5173) no se toca.
setlocal
set PUERTO=8080
cd /d "%~dp0"

echo.
echo === 1/3 Deteniendo la version publicada (si esta corriendo) ===
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PUERTO% .*LISTENING"') do taskkill /f /pid %%p >nul 2>&1

echo.
echo === 2/3 Compilando la web ===
call npm run build
if errorlevel 1 (
  echo.
  echo ERROR: la compilacion fallo. La version publicada queda detenida; corrige y vuelve a ejecutar.
  pause
  exit /b 1
)

echo.
echo === 3/3 Levantando la version publicada ===
start "Centro de Control - PUBLICADO (no cerrar)" /min cmd /k "cd /d "%~dp0backend" && set SERVIR_WEB=1&& set PUERTO_WEB=%PUERTO%&& node src\index.js"

echo.
echo Listo. Los usuarios entran desde su navegador a:
for /f "tokens=2 delims=:" %%i in ('ipconfig ^| findstr /c:"IPv4"') do for /f "tokens=*" %%j in ("%%i") do echo    http://%%j:%PUERTO%
echo.
echo (Queda una ventana minimizada "Centro de Control - PUBLICADO": no la cierres.)
pause
