# 允许其他内网机器访问（以管理员身份运行 PowerShell）
param([int]$Port = 8770)
$name = "Hydro Broadcast TCP $Port"
Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $name -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
Write-Host "已放行 TCP $Port（入站）"
