@echo off
rem FrameBoost PC - pick any window (YouTube, a video player, ...) and interpolate it.
rem Keyboard/mouse are not forwarded in this mode; Esc ends interpolation.
cd /d %~dp0
where node >nul 2>&1 || (echo Node.js is required: https://nodejs.org & pause & exit /b 1)
set FB_MODE=any
node launch.js
if errorlevel 1 pause
