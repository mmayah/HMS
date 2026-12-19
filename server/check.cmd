@echo off
chcp 65001 >nul
title El Nahas - Check
cd /d "%~dp0"
setlocal EnableExtensions
set "APP=%~dp0"
set "OUT=%APP%check-result.txt"
set "PORT=8080"

call :all > "%OUT%" 2>&1
type "%OUT%"
echo.
echo ================================================================
echo  Saved: %OUT%
echo  اتبعت الملف ده على الواتس (صغير) بدل الصور.
echo ================================================================
pause
exit /b 0

:all
echo ===== El Nahas server check =====
echo Folder: %APP%
echo.
echo --- 1) Files ---
for %%F in (server.js package.json start.cmd node.exe node.7z 7zr.exe public public\app.js public\index.html) do (
  if exist "%APP%%%F" (echo   OK      %%F) else (echo   MISSING %%F)
)
echo.
echo --- 2) Engine ---
if exist "%APP%node.exe" ("%APP%node.exe" -v 2>&1) else (echo   no local node.exe)
where node 2>nul && node -v 2>&1
echo.
echo --- 3) Port %PORT% ---
netstat -ano | findstr ":%PORT% " || echo   port %PORT% free
echo.
echo --- 4) Data folder ---
if not exist "%APP%data" mkdir "%APP%data" 2>nul
echo t>"%APP%data\_chk.txt" 2>nul
if exist "%APP%data\_chk.txt" (echo   data writable) else (echo   DATA NOT WRITABLE)
del "%APP%data\_chk.txt" >nul 2>nul
if exist "%APP%data\nahhas.db" (for %%A in ("%APP%data\nahhas.db") do echo   db size: %%~zA  date: %%~tA) else (echo   no db yet)
echo.
echo --- 5) Last 20 log lines ---
if exist "%APP%logs" (
  for /f "delims=" %%L in ('dir /b /o-d "%APP%logs\server-*.log" 2^>nul') do (
    echo   log: %%L
    set "NH_LOG=%APP%logs\%%L" & powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Content -LiteralPath $env:NH_LOG -Tail 20" 2>nul
    goto :lg
  )
)
echo   no log
:lg
echo.
echo --- 6) Defender ---
powershell -NoProfile -ExecutionPolicy Bypass -Command "try{$t=Get-MpThreatDetection -ErrorAction Stop|Sort-Object InitialDetectionTime -Descending|Select-Object -First 5; if($t){$t|%%{$_.InitialDetectionTime.ToString()+'  '+$_.Resources}}else{'no detections'}}catch{'cannot read: '+$_.Exception.Message}" 2>nul
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "try{$p=Get-MpPreference -ErrorAction Stop;$h=@($p.ExclusionPath|Where-Object{$_});if($h){'exclusions: '+($h -join ' ; ')}else{'no exclusions'}}catch{'cannot read prefs'}" 2>nul
echo.
echo --- 7) IPv4 ---
ipconfig | findstr /i "IPv4"
echo.
echo --- 8) Windows ---
ver
echo ===== end =====
exit /b 0
