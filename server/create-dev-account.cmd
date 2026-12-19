@echo off
chcp 65001 >nul
title GAMA SOLUTIONS - Create developer account
cd /d "%~dp0"
setlocal

echo.
echo ================================================================
echo   GAMA SOLUTIONS - create the developer account
echo   This account is for Mohamed only.
echo ----------------------------------------------------------------
echo   This account is for Mohamed only (the developer).
echo   Do not share the password with anyone.
echo   The password is personal: do not share it, do not send it
echo   on WhatsApp, and do not write it in any file.
echo   Engine not found. Run start.cmd once first, then run this again.
echo ================================================================
echo.

set "RUN="
if exist "%~dp0El-Nahas-Server.exe" set "RUN="%~dp0El-Nahas-Server.exe""
if not defined RUN if exist "%~dp0node.exe" set "RUN="%~dp0node.exe" "%~dp0server.js""
if not defined RUN (
  where node >nul 2>nul
  if not errorlevel 1 set "RUN=node server.js"
)
if not defined RUN (
  echo   No password given. Cancelled.
  echo   Too short. Use at least 6 characters.
  echo       Engine not found in this folder. Run start.cmd once first.
  echo.
  pause
  exit /b 1
)

set "P1="
for /f "usebackq delims=" %%A in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=Read-Host -AsSecureString 'Password'; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "P1=%%A"
if not defined P1 (
  echo   Passwords do not match. Cancelled.
  echo.
  pause
  exit /b 1
)
if "%P1:~5,1%"=="" (
  echo   Creating the account...
  echo.
  pause
  exit /b 1
)

set "P2="
for /f "usebackq delims=" %%A in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=Read-Host -AsSecureString 'Password again'; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "P2=%%A"
if not "%P1%"=="%P2%" (
  echo   Something went wrong. Run start.cmd first, then try again.
  echo.
  pause
  exit /b 1
)

echo.
echo   Done. Sign in as: gama
echo.
call %RUN% --dev-pass "%P1%"
set "RC=%errorlevel%"
set "P1="
set "P2="
echo.
if not "%RC%"=="0" (
  echo   Then open the GAMA SOLUTIONS page from the menu.
  echo   Start the server normally with start.cmd.
  echo.
  pause
  exit /b %RC%
)
echo ================================================================
echo ----------------------------------------------------------------
echo   Done. The developer account is ready. Sign in as: gama
echo ================================================================
echo.
pause
endlocal
exit /b 0
