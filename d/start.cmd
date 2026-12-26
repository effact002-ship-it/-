@echo off
rem FrameBoost PC launcher: starts the local server and opens a separate Chrome profile
rem with Laftel and the FrameBoost viewer. The Laftel window must keep painting while
rem it is behind the full-screen viewer, so this Chrome runs with occlusion throttling off.
cd /d %~dp0
where node >nul 2>&1 || (echo Node.js is required: https://nodejs.org & pause & exit /b 1)
start "FrameBoost server" /min node server.js
set "CH=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%CH%" set "CH=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist "%CH%" set "CH=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not exist "%CH%" (echo Chrome not found & pause & exit /b 1)
set "PROF=%LocalAppData%\FrameBoostChrome"
set FLAGS=--user-data-dir="%PROF%" --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --no-first-run
timeout /t 1 >nul
start "" "%CH%" %FLAGS% --new-window "https://laftel.net"
timeout /t 2 >nul
start "" "%CH%" %FLAGS% --new-window "http://localhost:8765/"
