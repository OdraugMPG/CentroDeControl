@echo off
rem Permite que los equipos de la red entren al Centro de Control publicado (puerto 8080).
rem Ejecutar UNA sola vez: clic derecho > "Ejecutar como administrador".
net session >nul 2>&1
if errorlevel 1 (
  echo Debes ejecutar este archivo como administrador: clic derecho ^> Ejecutar como administrador.
  pause
  exit /b 1
)
netsh advfirewall firewall delete rule name="Centro de Control 8080" >nul 2>&1
netsh advfirewall firewall add rule name="Centro de Control 8080" dir=in action=allow protocol=TCP localport=8080 profile=domain,private
echo.
echo Listo: el puerto 8080 queda abierto para la red de la empresa (perfiles Dominio y Privado).
pause
