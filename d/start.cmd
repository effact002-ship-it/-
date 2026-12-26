@echo off
rem FrameBoost PC: everything automatic (see launch.js).
rem Finds or opens the Laftel Chrome, makes the playing episode full screen,
rem opens the interpolation viewer full screen and captures the Laftel window.
rem Esc in the viewer ends interpolation. Log: launch.log
cd /d %~dp0
where node >nul 2>&1 || (echo Node.js is required: https://nodejs.org & pause & exit /b 1)
node launch.js
if errorlevel 1 pause
