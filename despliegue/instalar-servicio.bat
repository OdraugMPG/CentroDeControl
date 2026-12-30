@echo off
rem Centro de Control CD - instala el servicio de Windows «CentroControlCD» con NSSM (https://nssm.cc) y abre el puerto 8080.
rem Ejecutar UNA vez como administrador. Requiere nssm.exe en el PATH.
rem IMPORTANTE: un servicio corre sin escritorio. Los robots (Active y KiSoft) necesitan una sesión de Windows abierta:
rem ver docs\DESPLIEGUE_TI.md, sección «Robots».
setlocal
set SERVICIO=CentroControlCD
set PUERTO=8080
net session >nul 2>&1
if errorlevel 1 (
  echo Ejecuta este archivo como administrador.
  exit /b 1
)
where nssm >nul 2>&1
if errorlevel 1 (
  echo No encuentro nssm.exe. Descargalo de https://nssm.cc y agregalo al PATH.
  exit /b 1
)
set RAIZ=%~dp0..
if not exist "%RAIZ%\logs" mkdir "%RAIZ%\logs"
nssm install %SERVICIO% "%RAIZ%\despliegue\iniciar-produccion.bat"
nssm set %SERVICIO% DisplayName "Centro de Control CD"
nssm set %SERVICIO% AppDirectory "%RAIZ%\backend"
nssm set %SERVICIO% AppEnvironmentExtra PUERTO_WEB=%PUERTO%
nssm set %SERVICIO% Start SERVICE_AUTO_START
nssm set %SERVICIO% AppExit Default Restart
nssm set %SERVICIO% AppRestartDelay 10000
nssm set %SERVICIO% AppStdout "%RAIZ%\logs\servicio.log"
nssm set %SERVICIO% AppStderr "%RAIZ%\logs\servicio.log"
nssm set %SERVICIO% AppRotateFiles 1
nssm set %SERVICIO% AppRotateBytes 10485760

netsh advfirewall firewall delete rule name="Centro de Control %PUERTO%" >nul 2>&1
netsh advfirewall firewall add rule name="Centro de Control %PUERTO%" dir=in action=allow protocol=TCP localport=%PUERTO% profile=domain,private

nssm start %SERVICIO%
echo.
echo Servicio %SERVICIO% instalado e iniciado. Web: http://<IP o nombre del servidor>:%PUERTO%
echo Registro: %RAIZ%\logs\servicio.log
