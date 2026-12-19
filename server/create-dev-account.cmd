@echo off
chcp 65001 >nul
title GAMA SOLUTIONS - Create developer account
cd /d "%~dp0"
setlocal

echo.
echo ================================================================
echo   GAMA SOLUTIONS - create the developer account
echo   انشاء حساب المطور (GAMA SOLUTIONS)
echo ----------------------------------------------------------------
echo   This account is for Mohamed only (the developer).
echo   الحساب ده لمحمد بس - المطور - ومحدش تاني يستخدمه.
echo   The password is personal: do not share it, do not send it
echo   on WhatsApp, and do not write it in any file.
echo   الباسورد شخصي: ما تشاركوش وما تبعتوش على واتساب ولا تكتبوه في أي ملف.
echo ================================================================
echo.

rem ---------- 1) نلاقي المحرك اللي هيشغل السيرفر ----------
set "RUN="
if exist "%~dp0El-Nahas-Server.exe" set "RUN="%~dp0El-Nahas-Server.exe""
if not defined RUN if exist "%~dp0node.exe" set "RUN="%~dp0node.exe" "%~dp0server.js""
if not defined RUN (
  where node >nul 2>nul
  if not errorlevel 1 set "RUN=node server.js"
)
if not defined RUN (
  echo   [!] المحرك مش موجود في الفولدر ده.
  echo       شغّل start.cmd مرة واحدة الأول (بيفك المحرك)، وبعدها شغّل الملف ده تاني.
  echo       Engine not found in this folder. Run start.cmd once first.
  echo.
  pause
  exit /b 1
)

rem ---------- 2) الباسورد مرتين من غير ما يظهر ----------
set "P1="
for /f "usebackq delims=" %%A in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=Read-Host -AsSecureString 'Password / الباسورد'; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "P1=%%A"
if not defined P1 (
  echo   [!] مفيش باسورد. اتلغى. / No password given.
  echo.
  pause
  exit /b 1
)
if "%P1:~5,1%"=="" (
  echo   [!] الباسورد قصير - 6 حروف/أرقام على الأقل. / Too short, use 6+ characters.
  echo.
  pause
  exit /b 1
)

set "P2="
for /f "usebackq delims=" %%A in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=Read-Host -AsSecureString 'Again / تاني'; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "P2=%%A"
if not "%P1%"=="%P2%" (
  echo   [!] الباسوردين مش زي بعض. اتلغى. / Passwords do not match.
  echo.
  pause
  exit /b 1
)

rem ---------- 3) نعمل الحساب ----------
echo.
echo   بيتعمل الحساب... / Creating the account...
echo.
call %RUN% --dev-pass "%P1%"
set "RC=%errorlevel%"
set "P1="
set "P2="
echo.
if not "%RC%"=="0" (
  echo   [!] حصلت مشكلة (كود %RC%). / Something went wrong, code %RC%.
  echo       جرّب تشغيل start.cmd الأول وبعدها الملف ده تاني.
  echo.
  pause
  exit /b %RC%
)
echo ================================================================
echo   تم - اتعمل حساب المطور.
echo   سجّل دخول باسم:  gama
echo   وبعدها هتلاقي صفحة GAMA SOLUTIONS في القايمة.
echo   شغّل السيرفر عادي من start.cmd.
echo ----------------------------------------------------------------
echo   Done. The developer account is ready. Sign in as: gama
echo ================================================================
echo.
pause
endlocal
exit /b 0
