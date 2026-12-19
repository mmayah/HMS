@echo off
title El Nahas Hospital - Enable autostart
cd /d "%~dp0"
if /i "%~1"=="elevated" goto run
net session >nul 2>&1
if %errorlevel%==0 goto run
echo Enabling autostart: the server will start with Windows, hidden in the background.
echo Windows will ask for administrator approval once. Please approve it.
set "NH_SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $p = Start-Process -FilePath $env:ComSpec -ArgumentList @('/c', ('\"' + $env:NH_SELF + '\" elevated')) -Verb RunAs -Wait -PassThru; exit $p.ExitCode } catch { Write-Host ('Could not elevate: ' + $_.Exception.Message); exit 1 }"
if %errorlevel%==0 (echo Autostart enabled successfully.) else (echo Autostart was NOT enabled. See data\autostart.log for the real reason.)
pause
exit /b %errorlevel%
:run
set "NODE=%~dp0node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" "%~dp0install-autostart.js"
set "RC=%errorlevel%"
if %RC%==0 (echo Autostart enabled successfully.) else (echo Autostart was NOT enabled. See data\autostart.log for the real reason.)
pause
exit /b %RC%
