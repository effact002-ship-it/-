@echo off
cd /d C:\Users\1\fbbench\bench
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set PYTHONIOENCODING=utf-8
set RIFE_JS=C:\Users\1\fbbench\bench\rife_gl.js
set W=C:\Users\1\fbbench\rife
echo START > q9.log
if not exist scenes_sub\enter\meta.txt python mksub.py >> q9.log 2>&1
set SC=scenes_sub& set OW=1920& set OH=1080& set KS=0.2,0.4,0.6,0.8& set SCENES=pan,walk,enter
set SNAP=1& set STILL=0.35& set SUBP=0
node riferun.js %W% sub0 960 544 >> q9.log 2>&1
set SUBP=0.3
node riferun.js %W% sub1 960 544 >> q9.log 2>&1
python subscore.py sub0 sub1 >> q9.log 2>&1
python summ.py sub0 sub1 >> q9.log 2>&1
echo DONE >> q9.log
