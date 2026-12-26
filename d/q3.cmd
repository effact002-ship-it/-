@echo off
cd /d C:\Users\1\fbbench\bench
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set PYTHONIOENCODING=utf-8
set RIFE_JS=C:\Users\1\fbbench\bench\rife_gl.js
set W=C:\Users\1\fbbench\rife
echo START > q3.log
if not exist scenes_hd\effect\meta.txt (set SCALE=2& python gen.py >> q3.log 2>&1)
set SCALE=
set SC=scenes_hd& set OW=1920& set OH=1080& set KS=0.2,0.4,0.6,0.8
node riferun.js %W% h960 960 544 >> q3.log 2>&1
node riferun.js %W% h1440 1440 800 >> q3.log 2>&1
node riferun.js %W% h1920 1920 1088 >> q3.log 2>&1
set ANCH=0.333,0.667
node riferun.js %W% h1440a2 1440 800 >> q3.log 2>&1
node riferun.js %W% h1920a2 1920 1088 >> q3.log 2>&1
set ANCH=0.25,0.5,0.75
node riferun.js %W% h960a3 960 544 >> q3.log 2>&1
set ANCH=
set PERT=1
node riferun.js %W% h1920p 1920 1088 >> q3.log 2>&1
set PERT=
python summ.py h960 h1440 h1920 h1440a2 h1920a2 h960a3 h1920p >> q3.log 2>&1
echo DONE >> q3.log
