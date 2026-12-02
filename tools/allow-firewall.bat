@echo off
rem 允许其他内网机器访问大屏服务（需要"以管理员身份运行"）
set PORT=%~1
if "%PORT%"=="" set PORT=8770
netsh advfirewall firewall delete rule name="Hydro Broadcast TCP %PORT%" >nul 2>&1
netsh advfirewall firewall add rule name="Hydro Broadcast TCP %PORT%" dir=in action=allow protocol=TCP localport=%PORT%
echo.
echo 已放行 TCP %PORT%（入站）。若仍访问不了，检查路由器/交换机是否隔离了设备。
pause
