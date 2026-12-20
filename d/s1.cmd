@echo off
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
echo START > s1log.txt
set REPEAT=1& node sim.js 1x >> s1log.txt 2>&1
echo DONE >> s1log.txt
