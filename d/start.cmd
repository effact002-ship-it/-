@echo off
rem FrameBoost PC: starts the local server and the viewer window (GPU on).
rem Play Laftel in the "anime software" Chrome as usual, press full screen there,
rem then pick that window in the viewer.
cd /d %~dp0
where node >nul 2>&1 || (echo Node.js is required: https://nodejs.org & pause & exit /b 1)
set "CH=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%CH%" set "CH=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist "%CH%" set "CH=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not exist "%CH%" (echo Chrome not found & pause & exit /b 1)
netstat -ano | findstr /r /c:"127.0.0.1:8765 .*LISTENING" >nul || start "FrameBoost server" /min node server.js
timeout /t 1 >nul
start "" "%CH%" --user-data-dir="%LocalAppData%\FrameBoostViewer" --no-first-run --disable-background-timer-throttling --disable-renderer-backgrounding --app=http://localhost:8765/
