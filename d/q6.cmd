@echo off
cd /d C:\Users\1\fbbench\bench
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set PYTHONIOENCODING=utf-8
set RIFE_JS=C:\Users\1\fbbench\bench\rife_gl.js
set W=C:\Users\1\fbbench\rife
set SC=scenes_hd& set OW=1920& set OH=1080& set KS=0.2,0.4,0.6,0.8& set ANCH=0.25,0.5,0.75
echo START > q6.log
set MKS=2
node riferun.js %W% m2 960 544 >> q6.log 2>&1
set MKS=4
node riferun.js %W% m4 960 544 >> q6.log 2>&1
python summ.py h960a3 m2 m4 >> q6.log 2>&1
echo DONE >> q6.log
