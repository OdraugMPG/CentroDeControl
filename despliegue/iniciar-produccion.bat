@echo off
rem Centro de Control CD - arranque en producción.
rem Lo ejecuta el servicio de Windows (NSSM) o la tarea programada «al iniciar sesión». También sirve para probar a mano.
rem Entrega la API y la web compilada (frontend\dist) en el mismo puerto.
setlocal
cd /d "%~dp0..\backend"
if not exist "..\frontend\dist\index.html" (
  echo Falta compilar la web: ejecuta despliegue\actualizar.bat
  exit /b 1
)
if not defined PUERTO_WEB set PUERTO_WEB=8080
set SERVIR_WEB=1
node src\index.js
