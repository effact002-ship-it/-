@echo off
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
echo START > simlog.txt
if not exist anime.webm python mkvid2.py >> simlog.txt 2>&1
set REPEAT=1& node sim.js 1x >> simlog.txt 2>&1
set REPEAT=4& node sim.js 4x >> simlog.txt 2>&1
set REPEAT=8& node sim.js 8x >> simlog.txt 2>&1
set HZ60=1
set REPEAT=1& node sim.js 1x_60 >> simlog.txt 2>&1
set REPEAT=4& node sim.js 4x_60 >> simlog.txt 2>&1
set REPEAT=8& node sim.js 8x_60 >> simlog.txt 2>&1
echo DONE >> simlog.txt
