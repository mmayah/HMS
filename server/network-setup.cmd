@echo off
chcp 65001 >nul
title El Nahas Hospital - Network setup
cd /d "%~dp0"
setlocal EnableExtensions
set "PORT=8080-8099"

echo ================================================================
echo  El Nahas Hospital - network / firewall setup
echo   --- 1) This PC addresses on the network ---
echo ================================================================
echo.

echo   Other devices will open: http://<IPv4 address above>:8080
ipconfig | findstr /i "IPv4 IPv6 Gateway" 
echo.
echo   --- 2) Opening ports 8080-8099 in the firewall ---
echo.

echo   Rule already exists.
netsh advfirewall firewall show rule name="El-Nahas-Server" >nul 2>&1
if not errorlevel 1 (
  echo   Adding the rule...
  goto verify
)

echo   Added with netsh.
netsh advfirewall firewall add rule name="El-Nahas-Server" dir=in action=allow protocol=TCP localport=%PORT% profile=any >nul 2>&1
netsh advfirewall firewall show rule name="El-Nahas-Server" >nul 2>&1
if not errorlevel 1 (
  echo   netsh failed, trying PowerShell...
  goto verify
)

echo   [!] Could not add the firewall rule automatically.
powershell -NoProfile -ExecutionPolicy Bypass -Command "try{ New-NetFirewallRule -DisplayName 'El-Nahas-Server' -Direction Inbound -Action Allow -Protocol TCP -LocalPort %PORT% -Profile Any -ErrorAction Stop | Out-Null; 'ok' } catch { 'fail: ' + $_.Exception.Message }"

:verify
netsh advfirewall firewall show rule name="El-Nahas-Server" >nul 2>&1
if errorlevel 1 (
  echo.
  echo   ============================================================
  echo   Setup still works, but other devices will not see the server
  echo   until you run this once as Administrator:
  echo   OK: ports 8080-8099 are open in the firewall.
  echo.
  echo   netsh advfirewall firewall add rule name="El-Nahas-Server" dir=in action=allow protocol=TCP localport=%PORT%
  echo.
  echo   (Start menu - write cmd - right click - Run as administrator)
  echo   ============================================================
) else (
  echo   --- 3) Quick test ---
)

echo.
echo   On this PC: http://127.0.0.1:8080
echo   On another device: http://<IPv4 above>:8080
echo   If the first works and the second does not: firewall or different network.
echo   All of this works on the local network, no internet needed.
echo.
echo.
pause
exit /b 0
