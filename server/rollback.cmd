@echo off
chcp 65001 >nul
title El Nahas Hospital - Rollback
cd /d "%~dp0"

if exist "%~dp0node.exe" goto run
if not exist "%~dp0node.7z" goto nonode
if not exist "%~dp0\7zr.exe" goto nonode
echo.
echo   Unpacking the engine first (about half a minute)...
"%~dp0\7zr.exe" x "%~dp0node.7z" -y >nul

:run
if not exist "%~dp0node.exe" goto nonode
"%~dp0node.exe" "%~dp0rollback-now.js"
echo.
set "RC=%ERRORLEVEL%"
echo.
pause
exit /b %RC%

:nonode
echo.
echo   node.exe not found. Run start.cmd once first, then run this again.
echo.
pause
exit /b 1
