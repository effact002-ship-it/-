@echo off
rem FrameBoost PC - GOM Player: finds GOM Player's window and interpolates it (no window picking).
rem Play the video in GOM Player first (normal full screen, not exclusive). Ctrl+Shift+Q ends.
cd /d %~dp0
where node >nul 2>&1 || (echo Node.js is required: https://nodejs.org & pause & exit /b 1)
set FB_MODE=any
set FB_PROC=GOM
node launch.js
if errorlevel 1 pause
