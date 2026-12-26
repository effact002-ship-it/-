@echo off
cd /d C:\Users\1\fbbench\bench
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set PYTHONIOENCODING=utf-8
set RIFE_JS=C:\Users\1\fbbench\bench\rife_gl.js
echo START > q2.log
python worst.py r960 2 >> q2.log 2>&1
set PERT=1
node riferun.js C:\Users\1\fbbench\rife r960p 960 544 >> q2.log 2>&1
python summ.py r960 r960p >> q2.log 2>&1
echo DONE >> q2.log
