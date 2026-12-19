@echo off
title El Nahas Hospital - Enable autostart
cd /d "%~dp0"
set "NODE=%~dp0node.exe"
if not exist "%NODE%" set "NODE=node"
echo Enabling autostart: the server will start with Windows, hidden in the background.
echo Windows may ask for administrator approval once.
"%NODE%" "%~dp0install-autostart.js"
pause
