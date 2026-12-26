@echo off
cd /d C:\Users\1\fbbench\bench
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set PYTHONIOENCODING=utf-8
set RIFE_JS=C:\Users\1\fbbench\bench\rife_gl.js
set W=C:\Users\1\fbbench\rife
set SC=scenes_hd& set OW=1920& set OH=1080& set KS=0.2,0.4,0.6,0.8
echo START > q8.log
set SNAP=2& set STILL=0.35
node riferun.js %W% both2 960 544 >> q8.log 2>&1
python summ.py h960 both both2 >> q8.log 2>&1
echo DONE >> q8.log
