@echo off
cd /d %~dp0
set PYTHONIOENCODING=utf-8
set "FB_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
set "FB_ENGINE=%~dp0frameboost.js"
set "RIFE_JS=%~dp0rife_gl.js"
echo START > vlog.txt
node rifetest.js C:\Users\1\fbbench\rife 10 >> vlog.txt 2>&1
set "NN=C:\Users\1\fbbench\rife"
set PRESET=balanced
set OUTTAG=nnb2
node gpurun.js base >> vlog.txt 2>&1
python summ.py nnb nnb2 >> vlog.txt 2>&1
echo DONE >> vlog.txt
