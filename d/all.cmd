@echo off
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set "FB_ENGINE=%~dp0frameboost.js"
set "RIFE_JS=%~dp0rife_gl.js"
echo START > alog.txt
node rifetest.js C:\Users\1\fbbench\rife 5 >> alog.txt 2>&1
node smoke.js 2>&1 | findstr /v "READ-usage" >> alog.txt
echo DONE >> alog.txt
