@echo off
title El Nahas Hospital - Restart server
cd /d "%~dp0"
call "%~dp0stop.cmd" <nul
timeout /t 2 /nobreak >nul
call "%~dp0start.cmd"
