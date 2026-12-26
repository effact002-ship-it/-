@echo off
cd /d C:\Users\1\fbbench\bench
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set PYTHONIOENCODING=utf-8
set RIFE_JS=C:\Users\1\fbbench\bench\rife_gl.js
set W=C:\Users\1\fbbench\rife
set SC=scenes_hd& set OW=1920& set OH=1080& set KS=0.2,0.4,0.6,0.8
echo START > q7.log
set SNAP=1& set STILL=0
node riferun.js %W% sn1 960 544 >> q7.log 2>&1
set SNAP=0& set STILL=0.35
node riferun.js %W% st1 960 544 >> q7.log 2>&1
set SNAP=1& set STILL=0.35
node riferun.js %W% both 960 544 >> q7.log 2>&1
python summ.py h960 sn1 st1 both >> q7.log 2>&1
echo DONE >> q7.log
