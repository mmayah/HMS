@echo off
title El Nahas Hospital - Server
cd /d "%~dp0"
setlocal EnableExtensions

rem ============================================================
rem  El Nahas server launcher.
rem  - Bundled node.exe in this folder is always used first.
rem  - Works from any folder, including names with spaces.
rem  - All messages in this window are plain English on purpose:
rem    cmd.exe cannot reliably display Arabic batch text.
rem    Arabic instructions are in README-LOADTEST-AR.txt.
rem ============================================================

set "APP=%~dp0"
set "ENTRY=%APP%server.js"
set "BUNDLED="
if exist "%APP%El-Nahas-Server.exe" if not exist "%ENTRY%" goto runexe
if not exist "%ENTRY%" goto noentry

rem ---------- Engine: bundled first, system node only as fallback ----------
if exist "%APP%node.exe" (
  set "NODE=%APP%node.exe"
  set "BUNDLED=1"
  goto checkver
)

if exist "%APP%node.7z" if exist "%APP%7zr.exe" (
  echo.
  echo   First run only: unpacking the engine.
  echo   About half a minute. No internet needed.
  echo   Please leave this window open until it finishes.
  echo.
  "%APP%7zr.exe" x "%APP%node.7z" -y >nul
)
if exist "%APP%node.exe" (
  set "NODE=%APP%node.exe"
  set "BUNDLED=1"
  goto checkver
)

where node >nul 2>nul
if errorlevel 1 goto noengine
set "NODE=node"
goto checkver

rem ---------- Version check: run the engine, read output from a file ----------
rem Never parse a quoted command inside FOR /F: nested quotes can return
rem empty output and make a good engine look like version ".".
:checkver
set "VERFILE=%TEMP%\el-nahas-node-ver-%RANDOM%%RANDOM%.txt"
set "ERRFILE=%TEMP%\el-nahas-node-err-%RANDOM%%RANDOM%.txt"
"%NODE%" --version > "%VERFILE%" 2> "%ERRFILE%"
set "VRC=%ERRORLEVEL%"
if not "%VRC%"=="0" goto enginefail
set "NODEVER="
set /p NODEVER=<"%VERFILE%"
del "%VERFILE%" >nul 2>nul
del "%ERRFILE%" >nul 2>nul
if not defined NODEVER goto enginefail
rem NODEVER looks like v22.24.0 - strip the leading v, split on dots.
set "NODEVER=%NODEVER:v=%"
set "NODEMAJ="
set "NODEMIN="
for /f "tokens=1,2 delims=." %%A in ("%NODEVER%") do (
  set "NODEMAJ=%%A"
  set "NODEMIN=%%B"
)
if not defined NODEMAJ goto enginefail
if not defined NODEMIN set "NODEMIN=0"
rem Reject non-numeric values instead of misreading them as old.
set /a "MAJNUM=%NODEMAJ%" 2>nul
set /a "MINNUM=%NODEMIN%" 2>nul
if not "%MAJNUM%"=="%NODEMAJ%" goto enginefail
if %MAJNUM% LSS 22 goto oldnode
if %MAJNUM%==22 if %MINNUM% LSS 5 goto oldnode
goto mklog

:enginefail
echo.
echo ================================================================
echo   [!] The engine in this folder could not run.
echo   Engine: %NODE%
if exist "%ERRFILE%" type "%ERRFILE%"
echo.
echo   This is NOT a version problem. The file may be blocked by
echo   antivirus, damaged, or the download was incomplete.
echo   Fix: delete this whole folder, extract the ZIP again into a
echo   fresh folder, then run start.cmd. Do not install anything.
echo ================================================================
echo.
del "%VERFILE%" >nul 2>nul
del "%ERRFILE%" >nul 2>nul
pause
exit /b 1

:oldnode
echo.
echo ================================================================
echo   [!] Node.js version is too old: %NODEVER%
echo   This server needs Node.js 22.5 or newer.
echo   Fix: use the full package that contains node.exe inside the
echo   server folder. Nothing needs to be installed on this PC.
echo ================================================================
echo.
pause
exit /b 1

:mklog
if not exist "%APP%logs" mkdir "%APP%logs" 2>nul
rem Safe dated log name from PowerShell. Never rewrite the folder path:
rem spaces in the folder name are normal and every path here is quoted.
set "LOG=%APP%logs\server.log"
set "LOGDATE="
set "DATEFILE=%TEMP%\el-nahas-date-%RANDOM%%RANDOM%.txt"
powershell -NoProfile -Command "Get-Date -Format yyyyMMdd" > "%DATEFILE%" 2>nul
if exist "%DATEFILE%" set /p LOGDATE=<"%DATEFILE%"
del "%DATEFILE%" >nul 2>nul
if defined LOGDATE set "LOG=%APP%logs\server-%LOGDATE%.log"

echo.
echo   El Nahas server starting...
echo   Folder : %APP%
echo   Engine : %NODE% (v%NODEVER%)
echo   Log    : %LOG%
echo.

rem Test the log first: if redirection fails, run visible instead of dying silently.
>>"%LOG%" echo === start === 2>nul
if errorlevel 1 goto runvisible
"%NODE%" "%ENTRY%" %* >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
goto afterrun

:runvisible
echo.
echo   [!] Cannot write the log file: %LOG%
echo   The server will run visible in this window instead.
echo.
"%NODE%" "%ENTRY%" %*
set "RC=%ERRORLEVEL%"
echo.
echo ================================================================
echo  El Nahas server stopped.  Exit code: %RC%
echo  Folder : %APP%
echo ================================================================
echo.
pause
exit /b %RC%

:afterrun
rem Show the last 20 log lines so the reason is visible in this window.
if exist "%LOG%" (
  set "NH_LOG=%LOG%"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Content -LiteralPath $env:NH_LOG -Tail 20"
)
echo.
echo ================================================================
echo  El Nahas server stopped.  Exit code: %RC%
echo  Folder : %APP%
echo  Log    : %LOG%
echo  If that was not on purpose, send this log file.
echo ================================================================
echo.
pause
exit /b %RC%

:noentry
echo.
echo ================================================================
echo   [!] server.js is missing from this folder:
echo       %ENTRY%
echo.
echo   Fix:
echo   1) Delete this folder.
echo   2) Extract the server ZIP again into a fresh folder.
echo   3) Make sure you see: server.js, package.json, node.exe,
echo      public folder, start.cmd
echo ================================================================
echo.
pause
exit /b 1

:noengine
echo.
echo ================================================================
echo   [!] The engine node.exe is missing from this folder.
echo   Fix: delete this folder and extract the full server ZIP
echo   again. Nothing needs to be installed on this PC.
echo ================================================================
echo.
pause
exit /b 1

:runexe
echo.
echo  ================================================================
echo   El Nahas Hospital - server
echo   Folder: %APP%
echo  ================================================================
echo.
"%APP%El-Nahas-Server.exe" %*
set "RC=%ERRORLEVEL%"
echo.
echo  El Nahas server stopped.  Exit code: %RC%
if exist "%APP%data\log.txt" (
  echo.
  echo  ---- Last 20 lines of the server log ----
  set "NH_LOG=%APP%data\log.txt"
  powershell -NoProfile -Command "Get-Content -LiteralPath $env:NH_LOG -Tail 20 -ErrorAction SilentlyContinue"
)
echo.
pause
exit /b %RC%
