@echo off
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
echo START > sim2log.txt
set REPEAT=8& node sim.js 8x >> sim2log.txt 2>&1
set REPEAT=16& node sim.js 16x >> sim2log.txt 2>&1
set HZ60=1
set REPEAT=8& node sim.js 8x_60 >> sim2log.txt 2>&1
set REPEAT=1& node sim.js 1x_60 >> sim2log.txt 2>&1
echo DONE >> sim2log.txt
