@echo off
cd /d C:\Users\1\fbbench\bench
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set PYTHONIOENCODING=utf-8
set RIFE_JS=C:\Users\1\fbbench\bench\rife_gl.js
echo START > q1.log
node riferun.js C:\Users\1\fbbench\rife r960 960 544 >> q1.log 2>&1
set PERT=1
node riferun.js C:\Users\1\fbbench\rife r960p 960 544 >> q1.log 2>&1
set PERT=
node riferun.js C:\Users\1\fbbench\rife s1440 1440 800 >> q1.log 2>&1
node riferun.js C:\Users\1\fbbench\rife s1920 1920 1088 >> q1.log 2>&1
python summ.py r960 r960p s1440 s1920 >> q1.log 2>&1
echo DONE >> q1.log
