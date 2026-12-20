@echo off
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
echo START > rrlog.txt
node riferun.js C:\Users\1\fbbench\rife g960 960 544 >> rrlog.txt 2>&1
node riferun.js C:\Users\1\fbbench\rife g640 640 352 >> rrlog.txt 2>&1
node riferun.js C:\Users\1\fbbench\rife g480 480 288 >> rrlog.txt 2>&1
node riferun.js C:\Users\1\fbbench\rife g320 320 192 >> rrlog.txt 2>&1
python summ.py base f1 g960 g640 g480 g320 >> rrlog.txt 2>&1
echo DONE >> rrlog.txt
