@echo off
chcp 65001 >nul
title El Nahas Hospital - Network setup
cd /d "%~dp0"
setlocal EnableExtensions
set "PORT=8080-8099"

echo ================================================================
echo  El Nahas Hospital - network / firewall setup
echo  إعداد الشبكة والفايروول (مش محتاج إنترنت)
echo ================================================================
echo.

echo --- 1) عناوين الجهاز على الشبكة / this PC addresses ---
ipconfig | findstr /i "IPv4 IPv6 Gateway" 
echo.
echo   اللي الأجهزة التانية هتفتحه:  http://<عنوان IPv4 فوق>: %PORT%
echo.

echo --- 2) فتح البورت %PORT% في الفايروول ---
netsh advfirewall firewall show rule name="El-Nahas-Server" >nul 2>&1
if not errorlevel 1 (
  echo   القاعدة موجودة بالفعل / rule already exists
  goto verify
)

echo   بتعمل القاعدة... / adding rule...
netsh advfirewall firewall add rule name="El-Nahas-Server" dir=in action=allow protocol=TCP localport=%PORT% profile=any >nul 2>&1
netsh advfirewall firewall show rule name="El-Nahas-Server" >nul 2>&1
if not errorlevel 1 (
  echo   تم / added with netsh
  goto verify
)

echo   netsh ما نفعش — بنجرب PowerShell...
powershell -NoProfile -ExecutionPolicy Bypass -Command "try{ New-NetFirewallRule -DisplayName 'El-Nahas-Server' -Direction Inbound -Action Allow -Protocol TCP -LocalPort %PORT% -Profile Any -ErrorAction Stop | Out-Null; 'ok' } catch { 'fail: ' + $_.Exception.Message }"

:verify
netsh advfirewall firewall show rule name="El-Nahas-Server" >nul 2>&1
if errorlevel 1 (
  echo.
  echo   ============================================================
  echo   [!] ما قدرناش نضيف قاعدة الفايروول تلقائيًا.
  echo   [!] التنصيب مكمّل عادي — بس الأجهزة التانية مش هتشوف السيرفر
  echo       غير لما تشغّل الأمر ده مرة واحدة كـ Administrator:
  echo.
  echo   netsh advfirewall firewall add rule name="El-Nahas-Server" dir=in action=allow protocol=TCP localport=%PORT%
  echo.
  echo   (Start menu - write cmd - right click - Run as administrator)
  echo   ============================================================
) else (
  echo   ✔ البورت %PORT% مفتوح في الفايروول
)

echo.
echo --- 3) اختبار سريع ---
echo   من نفس الجهاز:  http://127.0.0.1:%PORT%
echo   من جهاز تاني على نفس السويتش:  http://<IPv4 فوق>:%PORT%
echo   لو الأول شغال والتاني لأ: الفايروول أو الشبكة مختلفة.
echo.
echo   ملاحظة: كل ده شغال على شبكة محلية بدون إنترنت.
echo.
pause
exit /b 0
