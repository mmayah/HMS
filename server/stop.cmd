@echo off
title El Nahas Hospital - Stop server
cd /d "%~dp0"
echo Stopping the El Nahas server (background supervisor + server)...
schtasks /End /TN ElNahasServer >nul 2>nul
rem Only stop THIS folder's server. Never kill another server.js (e.g. an old
rem installation on port 8080) - match the full path of this folder.
set "NH_APP=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$app=$env:NH_APP.TrimEnd('\'); Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($app,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and (($_.Name -eq 'wscript.exe' -and $_.CommandLine -like '*run-hidden.vbs*') -or ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*server.js*')) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo Server stopped. It will start again with Windows if autostart is enabled,
echo or when you run start.cmd.
pause
