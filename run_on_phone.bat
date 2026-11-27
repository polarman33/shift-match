@echo off
rem Opens SHIFT MATCH so a phone on the same Wi-Fi can use it. Leave this window open while you use it.
cd /d "%~dp0docs"
echo.
echo  SHIFT MATCH is running.
echo  On your phone (same Wi-Fi), open one of these in the browser:
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do for /f "tokens=*" %%b in ("%%a") do echo     http://%%b:5630
echo.
echo  If Windows asks about the firewall, allow "Private networks".
echo  Close this window to stop it.
echo.
python -m http.server 5630 --bind 0.0.0.0
