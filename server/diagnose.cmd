@echo off
chcp 65001 >nul
title El Nahas Hospital - Diagnose
cd /d "%~dp0"
setlocal EnableExtensions
set "APP=%~dp0"
set "OUT=%APP%logs\diagnose.txt"
set "NH_APP=%APP%"
if not exist "%APP%logs" mkdir "%APP%logs" 2>nul

call :run > "%OUT%" 2>&1
type "%OUT%"
echo.
echo ================================================================
echo  Saved to: %OUT%
echo   Send this file to the developer instead of photos.
echo ================================================================
pause
exit /b 0

:run
echo ================================================================
echo  El Nahas Hospital - server diagnose
echo  Folder: %APP%
echo ================================================================
echo.
echo --- 1) Windows / machine ---
ver
echo.
wmic os get Caption,Version,OSArchitecture 2>nul | findstr /v /r "^$"
echo.
echo --- 2) Required files in this folder ---
for %%F in (server.js package.json start.cmd diagnose.cmd node.7z 7zr.exe node.exe public) do (
  if exist "%APP%%%F" (echo   OK      %%F) else (echo   MISSING %%F)
)
echo.
echo --- 3) Engine (node) ---
if exist "%APP%node.exe" (
  for %%A in ("%APP%node.exe") do echo   node.exe size: %%~zA bytes, date: %%~tA
  "%APP%node.exe" -v 2>&1
) else (
  echo   node.exe not in folder
)
where node 2>nul && node -v 2>&1
echo.
echo --- 4) Folder contents ---
dir /b "%APP%"
echo.
echo --- 5) Port 8080 ---
netstat -ano | findstr ":8080" || echo   port 8080 is free
echo.
echo --- 6) Write permission in data folder ---
if not exist "%APP%data" mkdir "%APP%data" 2>nul
echo test>"%APP%data\_wtest.txt" 2>nul
if exist "%APP%data\_wtest.txt" (echo   data folder is writable) else (echo   CANNOT write to data folder)
del "%APP%data\_wtest.txt" >nul 2>nul
if exist "%APP%data\nahhas.db" (for %%A in ("%APP%data\nahhas.db") do echo   database size: %%~zA bytes, date: %%~tA) else (echo   no database yet - first run)
echo.
echo --- 7) Last 20 lines of the newest log ---
for /f "delims=" %%L in ('dir /b /o-d "%APP%logs\server-*.log" 2^>nul') do (
  echo   log: %%L
  set "NH_LOG=%APP%logs\%%L" & powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Content -LiteralPath $env:NH_LOG -Tail 20"
  goto :logdone
)
echo   no server log found
:logdone
echo.
echo --- 8) Windows Defender recent detections (if readable) ---
powershell -NoProfile -ExecutionPolicy Bypass -Command "try{ $t=Get-MpThreatDetection -ErrorAction Stop | Sort-Object InitialDetectionTime -Descending | Select-Object -First 5; if($t){$t | ForEach-Object { $_.InitialDetectionTime.ToString() + '  ' + $_.Resources } } else { 'no recent detections' } } catch { 'cannot read Defender log: ' + $_.Exception.Message }"
echo.
echo --- 9) Defender exclusions for this folder ---
powershell -NoProfile -ExecutionPolicy Bypass -Command "try{ $p=Get-MpPreference -ErrorAction Stop; $hit=@($p.ExclusionPath | Where-Object { $_ -and ($_ -like '*El-Nahas*' -or $_ -like ($env:NH_APP + '*')) }); if($hit){'excluded: ' + ($hit -join ', ')} else {'NOT excluded - add this folder to Defender exclusions'} } catch { 'cannot read Defender preferences' }"
echo.
echo --- done ---
exit /b 0
