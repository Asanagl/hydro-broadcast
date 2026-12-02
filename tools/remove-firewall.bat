@echo off
set PORT=%~1
if "%PORT%"=="" set PORT=8770
netsh advfirewall firewall delete rule name="Hydro Broadcast TCP %PORT%"
pause
