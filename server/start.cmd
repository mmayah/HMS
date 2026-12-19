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
goto detect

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


rem ---------- Already running? Open browser, do not start a second copy ----------
rem A second launch used to append to the log file the running server
rem holds open, print "used by another process" and hang. Detect OUR
rem instance first: server-url.txt + instance fingerprint via /api/hello.
rem An old/other server on the port never matches the fingerprint.
:detect
if not exist "%APP%server-url.txt" goto mklog
if not exist "%APP%data\instance-id.txt" goto mklog
set "NH_URLFILE=%APP%server-url.txt"
set "NH_IDFILE=%APP%data\instance-id.txt"
set "NH_OUT=%TEMP%\el-nahas-running-%RANDOM%%RANDOM%.txt"
powershell -NoProfile -Command "try { $u=(Get-Content -LiteralPath $env:NH_URLFILE -Raw).Trim(); $id=(Get-Content -LiteralPath $env:NH_IDFILE -Raw).Trim(); $h=Invoke-RestMethod -Uri ($u.TrimEnd('/') + '/api/hello') -TimeoutSec 2; if ($h.hms -eq $true -and $h.instance -eq $id) { Set-Content -LiteralPath $env:NH_OUT -Value $u -NoNewline; exit 0 } } catch {}; exit 1"
if errorlevel 1 goto mklog
set "URL="
set /p URL=<"%NH_OUT%"
del "%NH_OUT%" >nul 2>nul
if not defined URL goto mklog
echo.
echo   El Nahas server is already running in the background: %URL%
echo   Opening your browser now. Nothing was restarted.
echo   To stop it on purpose, run stop.cmd. To restart, run restart.cmd.
start "" "%URL%"
timeout /t 3 /nobreak >nul
exit /b 0

:mklog
if not exist "%APP%logs" mkdir "%APP%logs" 2>nul
if not exist "%APP%data" mkdir "%APP%data" 2>nul
rem Safe dated log name from PowerShell. Never rewrite the folder path:
rem spaces in the folder name are normal and every path here is quoted.
set "LOG=%APP%logs\server.log"
set "LOGDATE="
set "DATEFILE=%TEMP%\el-nahas-date-%RANDOM%%RANDOM%.txt"
powershell -NoProfile -Command "Get-Date -Format yyyyMMdd" > "%DATEFILE%" 2>nul
if exist "%DATEFILE%" set /p LOGDATE=<"%DATEFILE%"
del "%DATEFILE%" >nul 2>nul
if defined LOGDATE set "LOG=%APP%logs\server-%LOGDATE%.log"

rem ---------- First run: offer boot autostart (one UAC approval) ----------
rem NOTE: no labels and no goto inside a parenthesized block. cmd.exe
rem breaks on that (the window just flashes and closes on first run).
if exist "%APP%data\autostart-asked.txt" goto autostartdone
echo.
echo   First run: enable autostart so the server starts with Windows,
echo   hidden in the background, even before anyone logs in?
echo   Windows will ask for administrator approval once.
set "ANS="
set /p ANS=  Enable autostart now? [Y/N]:
if /i "%ANS%"=="Y" goto autostartnow
if /i "%ANS%"=="YES" goto autostartnow
echo asked> "%APP%data\autostart-asked.txt"
goto autostartdone
:autostartnow
"%NODE%" "%APP%install-autostart.js"
rem Only remember the question when enabling actually succeeded; a denied
rem UAC prompt must not silently burn the one-time offer forever.
if not errorlevel 1 echo asked> "%APP%data\autostart-asked.txt"
:autostartdone

rem ---------- Launch hidden in background, verify, then close ----------
rem The black console is NOT what keeps the server alive: a hidden
rem supervisor (run-hidden.vbs) runs it detached and restarts it on crash.
rem Closing this window or the browser does not stop the server.
rem But this window must NOT close before the server proves it is up:
rem it waits for server-url.txt (written only when listening/reusing).
echo.
echo   El Nahas server starting in the background...
echo   Folder : %APP%
echo   Engine : %NODE% (v%NODEVER%)
echo   Log    : %LOG%
del "%APP%server-url.txt" >nul 2>nul
>>"%LOG%" echo === start === 2>nul
if not errorlevel 1 goto launch
rem Log locked by a running copy: use a unique log instead of dying.
set "LOG=%APP%logs\server-%LOGDATE%-%RANDOM%%RANDOM%.log"
>>"%LOG%" echo === start === 2>nul
if errorlevel 1 goto runvisible
echo   Note: previous log was busy, using %LOG%
:launch
start "" /min wscript.exe "%APP%run-hidden.vbs" "%NODE%" "%ENTRY%" "%LOG%" --no-open %*
set /a TRIES=0
:waitup
if exist "%APP%server-url.txt" goto isup
set /a TRIES+=1
if %TRIES% GEQ 30 goto notup
timeout /t 1 /nobreak >nul
goto waitup
:isup
set "URL="
set /p URL=<"%APP%server-url.txt"
echo.
echo   Server is running in the background: %URL%
echo   Opening your browser now. Closing windows does NOT stop it.
echo   To stop it on purpose, run stop.cmd. To restart, run restart.cmd.
start "" "%URL%"
timeout /t 3 /nobreak >nul
exit /b 0
:notup
echo.
echo ================================================================
echo   [!] The server did NOT start within 30 seconds.
echo   Nothing was deleted. Your data folder is untouched.
echo   Log file: %LOG%
echo   ---- Last lines of the log ----
set "NH_LOG=%LOG%"
powershell -NoProfile -Command "Get-Content -LiteralPath $env:NH_LOG -Tail 20 -ErrorAction SilentlyContinue"
echo   ------------------------------------------------------------
echo   Common causes: antivirus blocking node.exe, or the ZIP was
echo   not fully extracted. Fix: extract the ZIP again into a fresh
echo   folder and run start.cmd there. Do not install anything.
echo ================================================================
echo.
pause
exit /b 1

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
