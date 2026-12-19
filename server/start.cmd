@echo off
chcp 65001 >nul
title El Nahas Hospital - Server
cd /d "%~dp0"
setlocal EnableExtensions

rem ============================================================
rem  0.36.143: غلاف التشغيل — مسارات مطلقة، فحص الملفات، لوج،
rem  وآخر ٢٠ سطر من مخرجات node بدل رسالة «server stopped» المبهمة.
rem ============================================================

set "APP=%~dp0"
set "ENTRY=%APP%server.js"
if not exist "%ENTRY%" if exist "%APP%El-Nahas-Server.exe" goto runexe

rem ---------- فحص ملف السيرفر قبل أي تشغيل ----------
if not exist "%ENTRY%" goto noentry

rem ---------- المحرك: node.exe في نفس المجلد أو node من النظام ----------
if exist "%APP%node.exe" goto havenode

if exist "%APP%node.7z" if exist "%APP%\7zr.exe" (
  echo.
  echo   First run only: unpacking the engine.
  echo   About half a minute. No internet needed.
  echo   Please leave this window open until it finishes.
  echo.
  "%APP%\7zr.exe" x "%APP%node.7z" -y >nul
)
if exist "%APP%node.exe" goto havenode

where node >nul 2>nul
if errorlevel 1 goto noengine
set "NODE=node"
goto checkver

:havenode
set "NODE=%APP%node.exe"
goto checkver

rem فحص إصدار المحرك: السيرفر محتاج Node 22.5 أو أحدث (node:sqlite)
:checkver
set "NODEMAJ="
set "NODEMIN="
for /f "usebackq tokens=1,2 delims=." %%A in (`"%NODE%" -p "process.versions.node" 2^>nul`) do (set "NODEMAJ=%%A" & set "NODEMIN=%%B")
if not defined NODEMAJ goto oldnode
if %NODEMAJ% LSS 22 goto oldnode
if %NODEMAJ%==22 if %NODEMIN% LSS 5 goto oldnode
goto mklog

:oldnode
echo.
echo ================================================================
echo   [!] Node.js version is too old: %NODEMAJ%.%NODEMIN%
echo   [!] إصدار Node اللي على الجهاز قديم ^(%NODEMAJ%.%NODEMIN%^) والسيرفر محتاج 22.5 أو أحدث.
echo   الحل: استخدم الحزمة اللي فيها node.exe جوه مجلد السيرفر،
echo   أو ثبّت Node.js 22 LTS من nodejs.org وشغّل start.cmd تاني.
echo ================================================================
echo.
pause
exit /b 1

:mklog
if not exist "%APP%logs" mkdir "%APP%logs" 2>nul
rem اسم ملف اللوج بتاريخ آمن من PowerShell (مش %DATE% اللي شكله بيختلف حسب لغة الويندوز)
rem وممنوع لمس مسار المجلد نفسه — المسافات في اسم المجلد طبيعية والمسار مقتبس
set "LOG=%APP%logs\server.log"
set "LOGDATE="
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "Get-Date -Format yyyyMMdd" 2^>nul`) do set "LOGDATE=%%D"
if defined LOGDATE set "LOG=%APP%logs\server-%LOGDATE%.log"

echo.
echo   El Nahas server starting...
echo   Folder : %APP%
echo   Log    : %LOG%
echo.

rem اختبار كتابة اللوج الأول: لو التوجيه فشل نشغّل السيرفر ظاهر بدل ما نموت بصمت
>>"%LOG%" echo === start === 2>nul
if errorlevel 1 goto runvisible
"%NODE%" "%ENTRY%" %* >> "%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
goto afterrun

:runvisible
echo.
echo   [!] Cannot write the log file: %LOG%
echo   [!] مش قادر أكتب ملف اللوج — السيرفر هيشتغل ظاهر في النافذة دي.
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

rem آخر ٢٠ سطر من مخرجات السيرفر — عشان السبب يبان في نفس النافذة
if exist "%LOG%" set "NH_LOG=%LOG%" & powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Content -LiteralPath $env:NH_LOG -Tail 20"

echo.
echo ================================================================
echo  El Nahas server stopped.  Exit code: %RC%
echo  Folder : %APP%
echo  Log    : %LOG%
echo  If that was not on purpose, send this log file (not a photo).
echo ================================================================
echo.
pause
exit /b %RC%

:noentry
echo.
echo ================================================================
echo   [!] server.js is missing from this folder:
echo       %ENTRY%
echo   [!] ملف السيرفر مش موجود في المسار ده:
echo       %ENTRY%
echo.
echo   Fix / الحل:
echo   1) Unzip the server package again into this same folder
echo      (Extract All ... choose C:\hospital\t\El-Nahas-Server)
echo   2) Make sure you see these files here: server.js, package.json,
echo      node.exe, public\  (a folder), start.cmd
echo   ================================================================
echo.
pause
exit /b 1

:noengine
echo.
echo ================================================================
echo   [!] The engine (node.exe) is missing and node is not installed.
echo   [!] المحرك node.exe مش موجود.
echo   1) Make sure node.7z and 7zr.exe are in this folder, run start.cmd again.
echo   2) Or install Node.js v22 from nodejs.org and run start.cmd again.
echo   ================================================================
echo.
pause
exit /b 1

:runexe
echo.
echo  ================================================================
echo   El Nahas Hospital - server
echo   Folder: %APP%
echo   لو ظهر أي خطأ أحمر تحت، صوّر الشاشة دي كلها.
echo  ================================================================
echo.
"%APP%El-Nahas-Server.exe" %*
set "RC=%ERRORLEVEL%"
echo.
echo  El Nahas server stopped.  Exit code: %RC%
if exist "%APP%data\log.txt" (
  echo.
  echo  ---- آخر ٢٠ سطر من سجل السيرفر ----
  set "NH_LOG=%APP%data\log.txt" & powershell -NoProfile -Command "Get-Content -LiteralPath $env:NH_LOG -Tail 20 -ErrorAction SilentlyContinue"
)
echo.
pause
exit /b %RC%
