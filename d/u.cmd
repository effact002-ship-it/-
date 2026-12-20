@echo off
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set "RIFE_JS=%~dp0rife_gl.js"
echo START > ulog.txt
set MODE=tex& node rifetest.js C:\Users\1\fbbench\rife 5 >> ulog.txt 2>&1
set MODE=ubo& node rifetest.js C:\Users\1\fbbench\rife 5 >> ulog.txt 2>&1
set MODE=
set REPEAT=1& node sim.js 1x >> ulog.txt 2>&1
echo DONE >> ulog.txt
